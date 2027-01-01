// URL del backend: definida en config.js (vacía = mismo origen)
const API = window.API_URL || "";

// El iPhone amplía la página al tocar un campo con letra de menos de 16px. Con este
// límite no lo hace, y ampliar con los dedos sigue funcionando. Solo en iOS: en Android
// no hace falta y sí que impediría ampliar.
if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)) {
  document.querySelector('meta[name="viewport"]').content = "width=device-width, initial-scale=1, maximum-scale=1";
}

let estadoApp = {
  token: localStorage.getItem("token"),
  usuario: localStorage.getItem("usuario") ? JSON.parse(localStorage.getItem("usuario")) : null,
  tipoUsuario: localStorage.getItem("tipoUsuario"), // 'clinica' o 'dentista'
  publicaciones: [],
  publicacionesVistas: {}, // por id, las que tienen una tarjeta pintada (ver app.publicaciones.tarjetaHtml)
  dentistasDisponibles: [], // en la búsqueda de una clínica: dentistas con días o semana marcados (ver publicaciones.cargar)
  enMapa: false, // la búsqueda se enseña en el mapa (pestaña "Mapa") en vez de en lista
  paginaActual: 1,
  hayMasPublicaciones: false,
  especialidades: [],
  archivosUsuario: [],
  filtros: {
    tipo: "",
    ciudad: "",
    especialidad: "",
    contrato: "",
    jornada: "",
    soloMias: false
  },
  publicacionActual: null,
  vistaActual: "publicaciones", // vista visible del listado (determina qué exporta el CSV)
  perfilContactoActual: null // perfil al que se está enviando una solicitud de contacto
};

// ============================================
// Módulo: Utilidades
// ============================================

const utils = {
  // El token caduca a los 7 días (ver backend/middleware/auth.js). Cuando eso pasa,
  // el backend responde 401 a todo lo autenticado. Sin este manejo el usuario se
  // queda "conectado" en apariencia mientras cada petición falla en silencio: las
  // pantallas se quedan vacías sin explicar por qué.
  //
  // Solo aplica si TENÍAMOS sesión: un 401 sin token es otra cosa (acceso anónimo a
  // algo protegido) y no debe echar a nadie. El flag evita que varias peticiones en
  // paralelo disparen varios avisos y varios logout a la vez.
  sesionCaducada() {
    if (!estadoApp.token || utils._cerrandoSesionCaducada) return;
    utils._cerrandoSesionCaducada = true;
    app.auth.logout("Tu sesión ha caducado. Vuelve a iniciar sesión.");
    setTimeout(() => { utils._cerrandoSesionCaducada = false; }, 1000);
  },

  // Confirmación mediante modal propio, en vez de confirm(): en algunos navegadores
  // (sobre todo móvil o dentro de un WebView) el diálogo nativo puede no llegar a
  // mostrarse y confirm() devuelve false sin más, dejando la acción sin efecto y sin
  // ningún aviso de qué ha pasado.
  confirmar(mensaje, textoBoton = "Confirmar") {
    return new Promise((resolve) => {
      document.getElementById("confirmarCampo").hidden = true;
      document.getElementById("confirmarMensaje").textContent = mensaje;
      document.getElementById("confirmarBotonOk").textContent = textoBoton;
      utils._resolverConfirmarPendiente = resolve;
      document.getElementById("modalConfirmar").classList.add("active");
    });
  },

  // Lo mismo pidiendo un dato, en vez de prompt() (que además enseñaría la contraseña).
  // Devuelve lo escrito, o null si se cancela.
  pedir(mensaje, { tipo = "text", valor = "", textoBoton = "Continuar" } = {}) {
    const respuesta = utils.confirmar(mensaje, textoBoton);
    const campo = document.getElementById("confirmarCampo");
    campo.type = tipo;
    campo.autocomplete = { email: "email", password: "current-password" }[tipo] || "off";
    campo.value = valor;
    campo.hidden = false;
    setTimeout(() => campo.focus(), 50);
    return respuesta.then(ok => {
      const escrito = campo.value;
      campo.value = "";
      return ok ? escrito : null;
    });
  },

  resolverConfirmar(resultado) {
    document.getElementById("modalConfirmar").classList.remove("active");
    const resolve = utils._resolverConfirmarPendiente;
    utils._resolverConfirmarPendiente = null;
    if (resolve) resolve(resultado);
  },

  // Variante tolerante a fallos para datos de adorno (contadores del panel): si la
  // petición falla devuelve null en vez de propagar. Las tarjetas se pintan igual y
  // la que no tiene dato muestra "—". Antes se pedían con `await` encadenados y sin
  // red: una sola que fallara abortaba el render y el panel entero quedaba en blanco.
  async requestOpcional(endpoint) {
    try {
      return await utils.request(endpoint);
    } catch {
      return null;
    }
  },

  // Cifra de una tarjeta de estadística. Si el dato no llegó, "—" (no 0: sería
  // mentir diciendo que hay cero cuando lo que hay es un fallo).
  cifra(respuesta, campo = "total") {
    const valor = respuesta?.[campo];
    return typeof valor === "number" ? valor : "—";
  },

  async request(endpoint, options = {}) {
    const headers = {
      "Content-Type": "application/json",
      ...options.headers
    };

    if (estadoApp.token) {
      headers.Authorization = `Bearer ${estadoApp.token}`;
    }

    // Si la respuesta tarda (arranque en frío del servidor gratuito), avisar con una barra
    // que no bloquea la pantalla y desaparece sola cuando el servidor responde
    let avisoVisible = false;
    const avisoLento = setTimeout(() => {
      avisoVisible = true;
      utils._peticionesLentas = (utils._peticionesLentas || 0) + 1;
      utils.mostrarAvisoServidor(true);
    }, 3000);

    try {
      const response = await fetch(API + endpoint, {
        ...options,
        headers
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 401) utils.sesionCaducada();
        throw new Error(data.error || "Error en la solicitud");
      }

      return data;
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      clearTimeout(avisoLento);
      if (avisoVisible) {
        utils._peticionesLentas = Math.max((utils._peticionesLentas || 1) - 1, 0);
        if (utils._peticionesLentas === 0) utils.mostrarAvisoServidor(false);
      }
    }
  },

  // URL de un archivo (foto de perfil, logo, Book, adjunto del chat). El backend ya no los sirve
  // sin sesión; como <img src> y los enlaces no pueden mandar la cabecera Authorization, la URL
  // lleva un testimonio corto (?t=) que solo sirve para archivos (ver archivos-acceso.js).
  urlArchivo(id, inline = false) {
    const params = [];
    if (inline) params.push("inline=1");
    if (estadoApp.tokenArchivos) params.push("t=" + encodeURIComponent(estadoApp.tokenArchivos));
    return `${API}/archivos/${id}/download${params.length ? "?" + params.join("&") : ""}`;
  },

  // Pide el testimonio de archivos y lo renueva cada 6 h (vale 12): así las imágenes de una
  // pestaña abierta mucho tiempo siguen cargando.
  async cargarTokenArchivos() {
    clearTimeout(utils._temporizadorTokenArchivos);
    if (!estadoApp.token) return;
    try {
      const respuesta = await utils.request("/auth/token-archivos");
      estadoApp.tokenArchivos = respuesta.token;
    } catch (e) {
      console.error("No se pudo obtener el testimonio de archivos", e);
    }
    utils._temporizadorTokenArchivos = setTimeout(() => utils.cargarTokenArchivos(), 6 * 60 * 60 * 1000);
  },

  // Barra superior "Despertando el servidor…": el servidor gratuito se duerme tras un rato
  // sin visitas y la primera petición puede tardar hasta un minuto
  mostrarAvisoServidor(visible) {
    let barra = document.getElementById("avisoServidor");
    if (!barra) {
      barra = document.createElement("div");
      barra.id = "avisoServidor";
      barra.className = "aviso-servidor";
      barra.setAttribute("role", "status");
      barra.textContent = "Despertando el servidor… la primera vez puede tardar hasta un minuto";
      document.body.appendChild(barra);
    }
    barra.classList.toggle("visible", visible);
  },

  async requestForm(endpoint, formData) {
    const headers = {};
    if (estadoApp.token) {
      headers.Authorization = `Bearer ${estadoApp.token}`;
    }

    try {
      const response = await fetch(API + endpoint, {
        method: "POST",
        headers,
        body: formData
      });

      const data = await response.json();

      if (!response.ok) {
        if (response.status === 401) utils.sesionCaducada();
        throw new Error(data.error || "Error en la solicitud");
      }

      return data;
    } catch (error) {
      console.error(error);
      throw error;
    }
  },

  // Texto con marcas de icono ("[[siren]] Suplencias") para meterlo en HTML: se escapa
  // todo y después cada marca se cambia por su icono (ver iconos.js)
  conIconos(texto) {
    return utils.escapeHtml(texto).replace(/\[\[([a-z-]+)\]\]/g, (marca, nombre) => (ICONOS[nombre] ? ico(nombre) : marca));
  },

  // Como `elemento.textContent = texto`, pero pintando los iconos marcados
  ponerTexto(elemento, texto) {
    elemento.innerHTML = utils.conIconos(texto);
  },

  mostrarAlerta(mensaje, tipo = "info") {
    const titulos = {
      success: "[[check-circle]] Hecho",
      error: "[[x-circle]] Error",
      info: "[[info]] Aviso"
    };
    const modal = document.getElementById("modalAlerta");
    const contenido = document.getElementById("modalAlertaContent");
    utils.ponerTexto(document.getElementById("alertaTitulo"), titulos[tipo] || titulos.info);
    document.getElementById("alertaMensaje").textContent = mensaje;
    contenido.classList.remove("modal-alerta-success", "modal-alerta-error", "modal-alerta-info");
    contenido.classList.add(`modal-alerta-${tipo}`);
    modal.classList.add("active");
  },

  cerrarAlerta() {
    document.getElementById("modalAlerta")?.classList.remove("active");
  },

  togglePassword(inputId, btn) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const mostrando = input.type === "text";
    input.type = mostrando ? "password" : "text";
    btn.innerHTML = ico(mostrando ? "eye" : "eye-slash");
    btn.setAttribute("data-tooltip", mostrando ? "Mostrar contraseña" : "Ocultar contraseña");
  },

  // El servidor guarda "2026-12-30 11:58:10" en hora UTC, sin decirlo: leída tal cual, el
  // navegador la toma por local y sale una o dos horas atrasada.
  fechaDeServidor(fecha) {
    const f = String(fecha || "");
    return new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(f) ? `${f.replace(" ", "T")}Z` : fecha);
  },

  formatearFecha(fecha) {
    const date = utils.fechaDeServidor(fecha);
    return date.toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
  },

  // "Balaguer (Lleida)", pero "Lleida" a secas en las capitales
  ciudadConProvincia(ciudad, provincia) {
    return provincia && provincia !== ciudad ? `${ciudad} (${provincia})` : ciudad || "";
  },

  // Formatea un día 'YYYY-MM-DD' como "14 ago" (sin desfases de zona horaria)
  formatearDia(iso) {
    const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String(iso || "");
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("es-ES", { day: "numeric", month: "short" });
  },

  NOMBRES_DIA_SEMANA: ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"],
  NOMBRES_DIA_SEMANA_CORTO: ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"],
  NOMBRES_TURNO: { manana: "mañana", tarde: "tarde", ambos: "mañana y tarde" },

  // "Lunes (mañana)" para un día de la semana de una colaboración: {dia, turno}
  formatearDiaSemana({ dia, turno } = {}) {
    const nombre = this.NOMBRES_DIA_SEMANA[dia - 1] || `Día ${dia}`;
    return `${nombre} (${this.NOMBRES_TURNO[turno] || turno})`;
  },

  // Compacto para tarjetas: "Lun mañana · Mié ambos"
  formatearDiasSemanaCompacto(diasSemana) {
    return (diasSemana || [])
      .map(({ dia, turno }) => `${this.NOMBRES_DIA_SEMANA_CORTO[dia - 1] || dia} ${this.NOMBRES_TURNO[turno] || turno}`)
      .join(" · ");
  },

  // Expande un rango 'YYYY-MM-DD' a la lista de días (ambos incluidos). Espejo
  // cliente de backend/fechas.js expandirRango, con tope de seguridad.
  expandirRango(desde, hasta) {
    if (!desde) return [];
    const fin = hasta || desde;
    if (fin < desde) return [desde];
    const dias = [];
    let d = new Date(desde + "T00:00:00");
    const limite = new Date(fin + "T00:00:00");
    let guard = 0;
    while (d <= limite && guard < 366) {
      dias.push(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`);
      d.setDate(d.getDate() + 1);
      guard++;
    }
    return dias;
  },

  // Avatar redondo (logo de clínica o foto de dentista) para poner junto a un
  // nombre. Devuelve "" si no hay foto, así que se puede meter siempre delante
  // del nombre sin comprobar antes si existe.
  // Foto o logo de una tarjeta; sin foto, el icono de clínica o de dentista
  avatarTarjetaHtml(fotoId, tipoUsuario) {
    return `<span class="tarjeta-avatar">${fotoId
      ? `<img src="${utils.urlArchivo(fotoId, true)}" alt="" loading="lazy">`
      : ico(tipoUsuario === "clinica" ? "hospital" : "stethoscope")}</span>`;
  },

  // Título de una publicación: su especialidad. Con tres o más no cabe: se dice y se
  // listan todas aparte.
  tituloPublicacion(especialidades) {
    if (especialidades.length > 2) return "Varias especialidades";
    return especialidades.join(" y ") || "Dentista";
  },

  // Cuando no hay nada que enseñar: qué falta, qué hacer y, si procede, el botón para ello
  vacioHtml(icono, titulo, texto = "", botonHtml = "") {
    return `<div class="empty-state"><span class="empty-state-icono">${ico(icono)}</span><h3>${titulo}</h3>${texto ? `<p>${texto}</p>` : ""}${botonHtml}</div>`;
  },

  // Mientras carga: siluetas grises con la forma de lo que va a salir. Tarda un poco en
  // verse (CSS) para no parpadear cuando la respuesta llega enseguida.
  siluetas({ tarjetas = 0, lineas = 0 }) {
    const linea = ancho => `<i style="width:${ancho}%"></i>`;
    const forma = tarjetas
      ? `<div class="publicaciones">${`<div class="silueta-tarjeta">${linea(35)}${linea(80)}${linea(60)}${linea(100)}</div>`.repeat(tarjetas)}</div>`
      : Array.from({ length: lineas }, (_, i) => linea([95, 80, 88, 60][i % 4])).join("");
    return `<div class="siluetas" role="status"><span class="solo-lectores">Cargando…</span>${forma}</div>`;
  },

  // Botón que es solo un icono: el texto va en la ayuda y para lectores de pantalla
  botonIcono(icono, texto, accion, clase = "") {
    return `<button type="button" class="btn-icono ${clase}" onclick="${accion}" aria-label="${utils.escapeHtml(texto)}" data-tooltip="${utils.escapeHtml(texto)}">${ico(icono)}</button>`;
  },

  // Clic en cualquier parte de una tarjeta que no sea un botón ni un enlace (ni al
  // seleccionar texto): abre su ficha. Con teclado se entra por el título, que es un botón.
  clicEnTarjeta(event, abrir) {
    if (event.target.closest("button, a, input, select") || String(window.getSelection())) return;
    abrir();
  },

  // "Encajas un 87 %" en una tarjeta: barra con el color de su apartado. Sin % (faltan
  // datos o no hay nada que comparar) no se pinta nada.
  barraCompatibilidad(pub) {
    if (pub.compat_porcentaje == null) return "";
    const pct = Number(pub.compat_porcentaje);
    return `<div class="tarjeta-compat" data-tooltip="Compatibilidad entre lo que buscáis los dos. En la ficha está el desglose.">
      ${ico("puzzle-piece")}<strong>${pct}%</strong><span class="tarjeta-compat-barra"><i style="width:${pct}%"></i></span></div>`;
  },

  avatarHtml(fotoId, size = 32) {
    if (!fotoId) return "";
    return `<img src="${utils.urlArchivo(fotoId, true)}" alt="" loading="lazy" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex-shrink:0;border:1px solid var(--gray-200);">`;
  },

  formatearTamanyo(bytes) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  },

  ordenarPorCiudadYEspecialidad(items) {
    return items.sort((a, b) => {
      const ciudadA = (a.ciudad || '').toLowerCase();
      const ciudadB = (b.ciudad || '').toLowerCase();
      if (ciudadA !== ciudadB) {
        return ciudadA.localeCompare(ciudadB);
      }
      const espA = (a.especialidades || '').toLowerCase();
      const espB = (b.especialidades || '').toLowerCase();
      return espA.localeCompare(espB);
    });
  },

  ordenarPorCiudadFechaEspecialidadSalario(items) {
    return items.sort((a, b) => {
      const ciudadA = (a.ciudad || '').toLowerCase();
      const ciudadB = (b.ciudad || '').toLowerCase();
      if (ciudadA !== ciudadB) {
        return ciudadA.localeCompare(ciudadB);
      }
      const fechaA = new Date(a.creado_en || 0);
      const fechaB = new Date(b.creado_en || 0);
      if (fechaA.getTime() !== fechaB.getTime()) {
        return fechaB - fechaA;
      }
      const espA = (a.especialidad_id || 0);
      const espB = (b.especialidad_id || 0);
      if (espA !== espB) {
        return espA - espB;
      }
      const salarioA = parseFloat(a.salario) || 0;
      const salarioB = parseFloat(b.salario) || 0;
      return salarioB - salarioA;
    });
  },

  escapeJsonForHtml(obj) {
    return JSON.stringify(obj).replace(/"/g, '&quot;');
  },

  // Color y etiqueta de cada estado de candidatura
  colorEstado(estado) {
    return {
      pendiente: 'var(--estado-pendiente)',
      vista: 'var(--estado-vista)',
      en_proceso: 'var(--primary)',
      entrevista: 'var(--estado-entrevista)',
      aceptada: 'var(--success)',
      rechazada: 'var(--danger)',
      retirada: 'var(--gray-400)',
      sin_respuesta: 'var(--gray-500)'
    }[estado] || 'var(--gray-400)';
  },

  textoEstado(estado) {
    return {
      pendiente: 'Pendiente',
      vista: 'CV visto',
      en_proceso: 'En proceso',
      entrevista: 'Entrevista',
      aceptada: 'Aceptada',
      rechazada: 'Rechazada',
      retirada: 'Retirada',
      sin_respuesta: 'Sin respuesta'
    }[estado] || estado;
  },

  // Selector de estado que usan las clínicas en las listas de candidatos
  selectorEstado(candidaturaId, estadoActual, onchangeJs) {
    // "Sin respuesta" la pone sola la plataforma a los 30 días; solo sale si es la actual
    const opciones = ['pendiente', 'vista', 'en_proceso', 'entrevista', 'aceptada', 'rechazada', ...(estadoActual === 'sin_respuesta' ? ['sin_respuesta'] : [])];
    return `
      <select onchange="${onchangeJs}" style="padding: 0.4rem 0.6rem; border: 1px solid var(--gray-300); border-radius: 4px; font-size: max(var(--letra-xs), 0.85rem); cursor: pointer;">
        ${opciones.map(e => `<option value="${e}" ${e === estadoActual ? 'selected' : ''}>${utils.textoEstado(e)}</option>`).join('')}
      </select>
    `;
  },

  // Línea de tiempo del progreso de una candidatura, pensada para el candidato.
  // Muestra las etapas Enviada → CV visto → En proceso → Entrevista → Aceptada,
  // resaltando hasta dónde ha llegado. Si fue rechazada o retirada, cierra en rojo/gris.
  lineaTiempoCandidatura(estado, actualizadoEn) {
    const etapas = [
      { clave: 'pendiente', etiqueta: 'Enviada', icono: ico('paper-plane-tilt') },
      { clave: 'vista', etiqueta: 'CV visto', icono: ico('eye') },
      { clave: 'en_proceso', etiqueta: 'En proceso', icono: ico('gear') },
      { clave: 'entrevista', etiqueta: 'Entrevista', icono: ico('handshake') },
      { clave: 'aceptada', etiqueta: 'Aceptada', icono: ico('confetti') }
    ];
    const orden = { pendiente: 0, vista: 1, en_proceso: 2, entrevista: 3, aceptada: 4 };
    const terminal = estado === 'rechazada' || estado === 'retirada' || estado === 'sin_respuesta';

    // En estados terminales, el índice alcanzado es hasta donde tenga sentido
    // (rechazada/retirada no avanzan por las etapas, así que solo marcamos "Enviada").
    const indiceActual = terminal ? 0 : (orden[estado] ?? 0);
    const verde = 'var(--success)';
    const gris = 'var(--gray-300)';
    const grisTexto = 'var(--gray-500)';

    let pasos = etapas.map((etapa, i) => {
      const alcanzada = i <= indiceActual;
      const esActual = i === indiceActual && !terminal;
      const color = alcanzada ? verde : gris;
      const conector = i < etapas.length - 1
        ? `<div style="flex: 1; height: 3px; background: ${i < indiceActual ? verde : gris}; min-width: 12px;"></div>`
        : '';
      return `
        <div style="display: flex; align-items: center; flex: ${i < etapas.length - 1 ? '1' : '0 0 auto'};">
          <div style="display: flex; flex-direction: column; align-items: center; gap: 0.3rem; flex: 0 0 auto;">
            <div style="width: 34px; height: 34px; border-radius: 50%; background: ${alcanzada ? color : 'white'}; border: 2px solid ${color}; display: flex; align-items: center; justify-content: center; font-size: 1rem; ${esActual ? 'box-shadow: 0 0 0 4px rgba(16,185,129,0.2);' : ''}">${alcanzada ? etapa.icono : ''}</div>
            <span style="font-size: var(--letra-xs); font-weight: ${esActual ? '700' : '500'}; color: ${alcanzada ? 'var(--success-tinta)' : grisTexto}; text-align: center; white-space: nowrap;">${etapa.etiqueta}</span>
          </div>
          ${conector}
        </div>`;
    }).join('');

    let cierreTerminal = '';
    if (terminal) {
      const color = estado === 'rechazada' ? 'var(--danger)' : estado === 'sin_respuesta' ? 'var(--gray-500)' : 'var(--gray-400)';
      const icono = estado === 'rechazada' ? ico('x') : estado === 'sin_respuesta' ? ico('hourglass-medium') : '↩';
      const etiqueta = estado === 'rechazada' ? 'No seleccionada' : estado === 'sin_respuesta' ? 'Sin respuesta' : 'Retirada';
      cierreTerminal = `
        <div style="display: flex; align-items: center; flex: 0 0 auto;">
          <div style="flex: 1; height: 3px; background: ${color}; min-width: 12px;"></div>
          <div style="display: flex; flex-direction: column; align-items: center; gap: 0.3rem;">
            <div style="width: 34px; height: 34px; border-radius: 50%; background: ${color}; border: 2px solid ${color}; display: flex; align-items: center; justify-content: center; font-size: 1rem; color: white; box-shadow: 0 0 0 4px ${estado === 'rechazada' ? 'rgba(239,68,68,0.2)' : 'rgba(156,163,175,0.2)'};">${icono}</div>
            <span style="font-size: var(--letra-xs); font-weight: 700; color: ${color}; white-space: nowrap;">${etiqueta}</span>
          </div>
        </div>`;
    }

    const fecha = actualizadoEn ? utils.formatearFecha(actualizadoEn) : '';
    return `
      <div style="margin: 0.5rem 0;">
        <div style="display: flex; align-items: flex-start; overflow-x: auto; padding: 0.5rem 0.25rem;">
          ${pasos}${cierreTerminal}
        </div>
        ${fecha ? `<p style="margin: 0.25rem 0 0 0; font-size: var(--letra-xs); color: var(--gray-500);">Última actualización: ${fecha}</p>` : ''}
      </div>`;
  },

  // Cómo se llama una publicación en la interfaz: si la publica una clínica es una
  // "oferta" (de empleo, suplencia o colaboración); si la publica un dentista, una
  // "solicitud" (de empleo o colaboración). `autorTipo`: "clinica" | "dentista".
  nombrePublicacion(autorTipo, plural = false) {
    if (autorTipo === "clinica") return plural ? "ofertas" : "oferta";
    return plural ? "solicitudes" : "solicitud";
  },

  // Lo que publica quien está usando la app ("mis ofertas" / "mis solicitudes") y lo que
  // publica la otra parte, que es lo que ve en los listados
  nombrePropias(plural = false) {
    return utils.nombrePublicacion(estadoApp.tipoUsuario, plural);
  },
  nombreAjenas(plural = false) {
    return utils.nombrePublicacion(estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica", plural);
  },

  // Etiqueta de una publicación con su tipo: "Oferta de empleo", "Oferta de
  // suplencia", "Solicitud de colaboración"… (la colaboración la puede publicar
  // cualquiera de los dos, así que se nombra por quién la publica)
  etiquetaTipoPublicacion(pub, conIcono = true) {
    const iconos = { oferta: ico('briefcase'), solicitud: ico('briefcase'), suplencia: ico('siren'), colaboracion: ico('handshake') };
    const icono = conIcono && iconos[pub.tipo] ? `${iconos[pub.tipo]} ` : "";
    const autor = pub.usuario_tipo || { solicitud: "dentista", oferta: "clinica", suplencia: "clinica" }[pub.tipo];
    if (!autor) return `${icono}Colaboración`; // colaboración de autor desconocido
    const nombre = utils.capitalizar(utils.nombrePublicacion(autor));
    const de = { oferta: "de empleo", solicitud: "de empleo", suplencia: "de suplencia", colaboracion: "de colaboración" }[pub.tipo];
    return `${icono}${nombre}${de ? " " + de : ""}`;
  },

  // Cómo se nombra una publicación al abrirla ("Ver …"): la suplencia y la colaboración
  // por su apartado; la de empleo, oferta (clínica) o solicitud (dentista)
  nombreAlVer(tipo, autorTipo) {
    if (tipo === "suplencia") return "suplencia";
    if (tipo === "colaboracion") return "colaboración";
    return utils.nombrePublicacion(autorTipo || (tipo === "solicitud" ? "dentista" : "clinica"));
  },

  capitalizar(texto) {
    return texto ? texto[0].toUpperCase() + texto.slice(1) : texto;
  },

  // Texto para meterlo como argumento entre comillas simples en un onclick="fn('…')":
  // primero se protege para JavaScript (\ y ') y después para el atributo HTML. En el
  // orden contrario, un nombre con apóstrofo ("L'Esguard") rompía el onclick.
  argJs(texto) {
    return utils.escapeHtml(String(texto ?? "").replace(/\\/g, "\\\\").replace(/'/g, "\\'"));
  },

  escapeHtml(texto) {
    if (texto === null || texto === undefined) return '';
    return String(texto)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  },

  // Bloque con las respuestas de criba de una candidatura (JSON [{pregunta,respuesta}]).
  respuestasCribaHtml(raw) {
    let arr = [];
    try { arr = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : []; } catch (e) { return ''; }
    if (!Array.isArray(arr) || arr.length === 0) return '';
    return `<div style="margin: 0.5rem 0 0 0; padding: 0.75rem; background: var(--success-fondo); border-radius: 6px; border-left: 3px solid var(--success);">
      <p style="margin: 0 0 0.5rem 0; font-size: max(var(--letra-xs), 0.8rem); font-weight: 600; color: var(--success-tinta);">${ico('clipboard-text')} Respuestas de criba</p>
      ${arr.map(r => `<div style="margin-bottom: 0.5rem;">
        <p style="margin: 0; font-size: max(var(--letra-xs), 0.82rem); color: var(--success); font-weight: 600;">${utils.escapeHtml(r.pregunta)}</p>
        <p style="margin: 0; font-size: max(var(--letra-s), 0.88rem); color: var(--gray-700); white-space: pre-wrap;">${utils.escapeHtml(r.respuesta)}</p>
      </div>`).join('')}
    </div>`;
  },

  ocultarElementos(...ids) {
    ids.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = "none";
    });
  }
};

// ============================================
// Módulo: Landing
// ============================================

const app = {
  landing: {
    seleccionarTipo(tipo) {
      if (tipo === 'empresa') {
        app.modal.abrirAuthEmpresa();
      } else {
        app.modal.abrirAuthCandidato();
      }
    },

    // Los botones de la cabecera repiten los dos grandes de la portada: solo salen
    // cuando, al bajar, esos ya no se ven.
    vigilarBotones() {
      if (this._vigilante) return;
      const cabecera = document.getElementById("navButtonsLanding");
      this._vigilante = new IntersectionObserver(([e]) => cabecera.classList.toggle("oculto", e.isIntersecting),
        { rootMargin: "-70px 0px 0px 0px" });
      this._vigilante.observe(document.getElementById("portadaBotones"));
    }
  },

  // ============================================
  // Módulo: Calendario de días (widget reutilizable)
  // Rejilla mensual donde el usuario marca/desmarca días. Lo usan el alta de
  // suplencia (días que cubre) y la disponibilidad del dentista. Cada instancia
  // se identifica por el id del contenedor donde se pinta.
  // ============================================

  calendario: {
    _inst: {},
    NOMBRES_MES: ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"],
    DIAS_SEMANA: ["L","M","X","J","V","S","D"],

    hoyISO() {
      const h = new Date();
      return `${h.getFullYear()}-${String(h.getMonth()+1).padStart(2,"0")}-${String(h.getDate()).padStart(2,"0")}`;
    },

    // Crea (o reinicia) una instancia en `containerId`. `seleccion` es un array de
    // días 'YYYY-MM-DD'; `onChange(dias)` se llama en cada cambio.
    crear(containerId, { seleccion = [], onChange } = {}) {
      const base = seleccion.length ? new Date(seleccion.slice().sort()[0] + "T00:00:00") : new Date();
      this._inst[containerId] = {
        seleccion: new Set(seleccion),
        anyo: base.getFullYear(),
        mes: base.getMonth(),
        onChange: onChange || (() => {})
      };
      this.render(containerId);
    },

    obtener(containerId) {
      return [...(this._inst[containerId]?.seleccion || [])].sort();
    },

    fijar(containerId, dias) {
      const inst = this._inst[containerId];
      if (!inst) return;
      inst.seleccion = new Set(dias);
      this.render(containerId);
    },

    cambiarMes(containerId, delta) {
      const inst = this._inst[containerId];
      if (!inst) return;
      let m = inst.mes + delta;
      inst.anyo += Math.floor(m / 12);
      inst.mes = ((m % 12) + 12) % 12;
      this.render(containerId);
    },

    toggle(containerId, fecha) {
      const inst = this._inst[containerId];
      if (!inst) return;
      if (inst.seleccion.has(fecha)) inst.seleccion.delete(fecha);
      else inst.seleccion.add(fecha);
      inst.onChange([...inst.seleccion].sort());
      this.render(containerId);
    },

    render(containerId) {
      const inst = this._inst[containerId];
      const cont = document.getElementById(containerId);
      if (!inst || !cont) return;

      const { anyo, mes, seleccion } = inst;
      const hoy = this.hoyISO();
      const primero = new Date(anyo, mes, 1);
      // getDay(): 0=domingo..6=sábado → convertir a semana que empieza en lunes
      const offset = (primero.getDay() + 6) % 7;
      const diasEnMes = new Date(anyo, mes + 1, 0).getDate();

      let celdas = "";
      for (let i = 0; i < offset; i++) celdas += `<div class="cal-celda cal-vacia"></div>`;
      for (let d = 1; d <= diasEnMes; d++) {
        const fecha = `${anyo}-${String(mes+1).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
        const pasado = fecha < hoy;
        const sel = seleccion.has(fecha);
        const clases = ["cal-celda", "cal-dia"];
        if (sel) clases.push("cal-sel");
        if (pasado) clases.push("cal-pasado");
        const onclick = pasado ? "" : ` onclick="app.calendario.toggle('${containerId}','${fecha}')"`;
        celdas += `<div class="${clases.join(" ")}"${onclick}>${d}</div>`;
      }

      const total = seleccion.size;
      cont.innerHTML = `
        <div class="cal-widget">
          <div class="cal-cabecera">
            <button data-tooltip="Mes anterior" type="button" class="cal-nav" onclick="app.calendario.cambiarMes('${containerId}',-1)">‹</button>
            <strong>${this.NOMBRES_MES[mes]} ${anyo}</strong>
            <button data-tooltip="Mes siguiente" type="button" class="cal-nav" onclick="app.calendario.cambiarMes('${containerId}',1)">›</button>
          </div>
          <div class="cal-rejilla cal-semana">${this.DIAS_SEMANA.map(x => `<div class="cal-celda cal-nombre-dia">${x}</div>`).join("")}</div>
          <div class="cal-rejilla">${celdas}</div>
          <p class="cal-resumen">${total === 0 ? "Ningún día seleccionado" : `${total} día${total===1?"":"s"} seleccionado${total===1?"":"s"}`}</p>
        </div>`;
    }
  },

  // ============================================
  // Módulo: Selector de días de la semana + turno (para "Colaboración": lunes a
  // sábado, cada uno con mañana/tarde/ambos). A diferencia de app.calendario, no hay
  // mes que navegar: son 6 filas fijas con dos casillas cada una.
  // ============================================

  diasSemana: {
    _inst: {},
    NOMBRES_DIA: ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"],

    // `seleccion` es un array [{dia, turno}]; `onChange(dias)` se llama en cada cambio.
    crear(containerId, { seleccion = [], onChange } = {}) {
      const mapa = new Map();
      seleccion.forEach(({ dia, turno }) => {
        mapa.set(dia, { manana: turno === "manana" || turno === "ambos", tarde: turno === "tarde" || turno === "ambos" });
      });
      this._inst[containerId] = { mapa, onChange: onChange || (() => {}) };
      this.render(containerId);
    },

    // Del mapa interno {dia: {manana, tarde}} a la forma que espera el backend
    obtener(containerId) {
      const inst = this._inst[containerId];
      if (!inst) return [];
      const dias = [];
      for (const [dia, { manana, tarde }] of inst.mapa) {
        if (!manana && !tarde) continue;
        dias.push({ dia, turno: manana && tarde ? "ambos" : (manana ? "manana" : "tarde") });
      }
      return dias.sort((a, b) => a.dia - b.dia);
    },

    toggle(containerId, dia, parte) {
      const inst = this._inst[containerId];
      if (!inst) return;
      const actual = inst.mapa.get(dia) || { manana: false, tarde: false };
      actual[parte] = !actual[parte];
      inst.mapa.set(dia, actual);
      inst.onChange(this.obtener(containerId));
      this.render(containerId);
    },

    render(containerId) {
      const inst = this._inst[containerId];
      const cont = document.getElementById(containerId);
      if (!inst || !cont) return;

      const filas = this.NOMBRES_DIA.map((nombre, i) => {
        const dia = i + 1; // 1=lunes .. 6=sábado
        const estado = inst.mapa.get(dia) || { manana: false, tarde: false };
        return `
          <div class="dias-semana-fila">
            <span class="dias-semana-nombre">${nombre}</span>
            <label class="dias-semana-turno">
              <input type="checkbox" ${estado.manana ? "checked" : ""} onchange="app.diasSemana.toggle('${containerId}',${dia},'manana')"> Mañana
            </label>
            <label class="dias-semana-turno">
              <input type="checkbox" ${estado.tarde ? "checked" : ""} onchange="app.diasSemana.toggle('${containerId}',${dia},'tarde')"> Tarde
            </label>
          </div>`;
      }).join("");

      const total = this.obtener(containerId).length;
      cont.innerHTML = `
        <div class="dias-semana-widget">
          ${filas}
          <p class="cal-resumen">${total === 0 ? "Ningún día seleccionado" : `${total} día${total===1?"":"s"} a la semana seleccionado${total===1?"":"s"}`}</p>
        </div>`;
    }
  },

  // ============================================
  // Módulo: Disponibilidad del dentista para suplencias
  // ============================================

  disponibilidad: {
    _cargada: false,

    async cargar() {
      this._cargada = true;
      try {
        const data = await utils.request("/disponibilidad");
        app.calendario.crear("disponibilidadCalendario", { seleccion: data.dias || [] });
        const sel = document.getElementById("radioDesplazamiento");
        // radio_km null = por defecto: se muestra el valor sugerido por el backend
        if (sel) sel.value = String(data.radio_km != null ? data.radio_km : (data.radio_km_defecto ?? 25));

        // Empleo (cuándo puede empezar): una fecha <= hoy es "inmediata"
        const hoy = app.calendario.hoyISO();
        const estado = document.getElementById("dispEstado");
        const desde = document.getElementById("dispDesde");
        if (estado && desde) {
          estado.value = !data.disponible_desde ? "" : (data.disponible_desde <= hoy ? "inmediata" : "fecha");
          desde.value = data.disponible_desde && data.disponible_desde > hoy ? data.disponible_desde : "";
          desde.min = hoy;
          this.actualizarFecha();
        }
        const jornada = document.getElementById("dispJornada");
        if (jornada) jornada.value = data.jornada_pref || "";
      } catch (error) {
        app.calendario.crear("disponibilidadCalendario", { seleccion: [] });
      }

      // Disponibilidad semanal (para "Colaboración"), independiente de la anterior
      try {
        const data = await utils.request("/disponibilidad-semanal");
        app.diasSemana.crear("disponibilidadSemanalDias", { seleccion: data.dias || [] });
      } catch (error) {
        app.diasSemana.crear("disponibilidadSemanalDias", { seleccion: [] });
      }
    },

    // El campo de fecha solo se muestra con "A partir de una fecha"
    actualizarFecha() {
      const estado = document.getElementById("dispEstado");
      const grupo = document.getElementById("dispDesdeGroup");
      if (estado && grupo) grupo.style.display = estado.value === "fecha" ? "" : "none";
    },

    async guardar() {
      const dias = app.calendario.obtener("disponibilidadCalendario");
      const diasSemana = app.diasSemana.obtener("disponibilidadSemanalDias");
      const sel = document.getElementById("radioDesplazamiento");
      const radio_km = sel ? parseInt(sel.value) : NaN;

      const estado = document.getElementById("dispEstado")?.value || "";
      const hoy = app.calendario.hoyISO();
      let disponible_desde = null;
      if (estado === "inmediata") disponible_desde = hoy;
      if (estado === "fecha") {
        disponible_desde = document.getElementById("dispDesde").value;
        if (!disponible_desde) {
          utils.mostrarAlerta("Indica desde qué fecha estás disponible", "error");
          return;
        }
      }
      const jornada_pref = document.getElementById("dispJornada")?.value || null;

      try {
        await utils.request("/disponibilidad", {
          method: "PUT",
          body: JSON.stringify({ dias, disponible_desde, jornada_pref, ...(Number.isNaN(radio_km) ? {} : { radio_km }) })
        });
        await utils.request("/disponibilidad-semanal", {
          method: "PUT",
          body: JSON.stringify({ dias: diasSemana })
        });
        utils.mostrarAlerta(dias.length || diasSemana.length || disponible_desde ? "Disponibilidad guardada" : "Disponibilidad vaciada", "success");
        app.modal.cerrarPerfil();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Vista de calendario mensual de suplencias
  // ============================================

  suplenciasCalendario: {
    anyo: null,
    mes: null, // 1-12

    verCalendario() {
      if (this.anyo == null) {
        const hoy = new Date();
        this.anyo = hoy.getFullYear();
        this.mes = hoy.getMonth() + 1;
      }
      document.getElementById("publicacionesContainer").style.display = "none";
      document.getElementById("suplenciasCalendarioContainer").style.display = "block";
      document.getElementById("btnVistaCalendario").classList.add("active");
      document.getElementById("btnVistaLista").classList.remove("active");
      this.render();
    },

    verLista() {
      document.getElementById("suplenciasCalendarioContainer").style.display = "none";
      document.getElementById("publicacionesContainer").style.display = "";
      document.getElementById("btnVistaLista").classList.add("active");
      document.getElementById("btnVistaCalendario").classList.remove("active");
      app.publicaciones.cargar();
    },

    cambiarMes(delta) {
      let m = (this.mes - 1) + delta;
      this.anyo += Math.floor(m / 12);
      this.mes = ((m % 12) + 12) % 12 + 1;
      this.render();
    },

    // Clic en un día con suplencias: pasa a la lista filtrada por esa fecha
    irADia(fecha) {
      app.filtros.fijarDias([fecha]);
      this.verLista();
    },

    async render() {
      const cont = document.getElementById("suplenciasCalendarioContainer");
      if (!cont) return;
      cont.innerHTML = utils.siluetas({ lineas: 6 });

      // La clínica ve los dentistas que tienen libre cada día (sus suplencias son ellos)
      const deDentistas = estadoApp.tipoUsuario === "clinica";
      let dias = {};
      try {
        const data = await utils.request(`/suplencias/calendario?anyo=${this.anyo}&mes=${this.mes}${deDentistas ? "&dentistas=1" : ""}`);
        dias = data.dias || {};
      } catch (e) {
        cont.innerHTML = `<p style="color:var(--danger);padding:1rem;">No se pudo cargar el calendario.</p>`;
        return;
      }

      const hoy = app.calendario.hoyISO();
      const primero = new Date(this.anyo, this.mes - 1, 1);
      const offset = (primero.getDay() + 6) % 7; // semana que empieza en lunes
      const diasEnMes = new Date(this.anyo, this.mes, 0).getDate();

      let celdas = "";
      for (let i = 0; i < offset; i++) celdas += `<div class="cal-celda cal-vacia"></div>`;
      for (let d = 1; d <= diasEnMes; d++) {
        const fecha = `${this.anyo}-${String(this.mes).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
        const items = dias[fecha] || [];
        const pasado = fecha < hoy;
        if (items.length > 0 && !pasado) {
          const hayUrgente = items.some(x => x.urgente);
          const ciudades = [...new Set(items.map(x => x.ciudad).filter(Boolean))].join(", ");
          celdas += `<div class="supcal-dia${hayUrgente ? " supcal-urgente" : ""}" title="${utils.escapeHtml(ciudades)}" onclick="app.suplenciasCalendario.irADia('${fecha}')">
            <span class="supcal-num">${d}</span>
            <span class="supcal-badge">${items.length}</span>
          </div>`;
        } else {
          celdas += `<div class="cal-celda supcal-vacio${pasado ? " cal-pasado" : ""}">${d}</div>`;
        }
      }

      cont.innerHTML = `
        <div class="supcal-widget">
          <div class="cal-cabecera">
            <button data-tooltip="Mes anterior" type="button" class="cal-nav" onclick="app.suplenciasCalendario.cambiarMes(-1)">‹</button>
            <strong>${app.calendario.NOMBRES_MES[this.mes - 1]} ${this.anyo}</strong>
            <button data-tooltip="Mes siguiente" type="button" class="cal-nav" onclick="app.suplenciasCalendario.cambiarMes(1)">›</button>
          </div>
          <div class="cal-rejilla cal-semana">${app.calendario.DIAS_SEMANA.map(x => `<div class="cal-celda cal-nombre-dia">${x}</div>`).join("")}</div>
          <div class="cal-rejilla">${celdas}</div>
          <p class="cal-resumen">${deDentistas
            ? "El número es cuántos dentistas tienen libre ese día. Haz clic en un día para verlos."
            : "Haz clic en un día para ver sus suplencias. En rojo, los días con alguna urgente."}</p>
        </div>`;
    }
  },

  // ============================================
  // Módulo: Vista de calendario mensual de colaboraciones
  // ============================================
  //
  // A diferencia de suplenciasCalendario (fechas concretas), aquí una misma
  // colaboración aparece en TODOS los días del mes que caen en su día de la semana:
  // el backend (/colaboraciones/calendario) ya hace esa expansión, así que el
  // renderizado es idéntico al de suplencias salvo por no tener "urgente".

  colaboracionesCalendario: {
    anyo: null,
    mes: null, // 1-12

    verCalendario() {
      if (this.anyo == null) {
        const hoy = new Date();
        this.anyo = hoy.getFullYear();
        this.mes = hoy.getMonth() + 1;
      }
      document.getElementById("publicacionesContainer").style.display = "none";
      document.getElementById("colaboracionesCalendarioContainer").style.display = "block";
      document.getElementById("btnVistaCalendarioColab").classList.add("active");
      document.getElementById("btnVistaListaColab").classList.remove("active");
      this.render();
    },

    verLista() {
      document.getElementById("colaboracionesCalendarioContainer").style.display = "none";
      document.getElementById("publicacionesContainer").style.display = "";
      document.getElementById("btnVistaListaColab").classList.add("active");
      document.getElementById("btnVistaCalendarioColab").classList.remove("active");
      app.publicaciones.cargar();
    },

    cambiarMes(delta) {
      let m = (this.mes - 1) + delta;
      this.anyo += Math.floor(m / 12);
      this.mes = ((m % 12) + 12) % 12 + 1;
      this.render();
    },

    // Clic en un día con colaboraciones: se abre el detalle (o la lista, si hay
    // varias) de esas colaboraciones concretas, igual que desde una notificación.
    irADia(ids) {
      app.rutas.abrirColaboraciones(ids.join(","));
    },

    async render() {
      const cont = document.getElementById("colaboracionesCalendarioContainer");
      if (!cont) return;
      cont.innerHTML = utils.siluetas({ lineas: 6 });

      let dias = {};
      try {
        const data = await utils.request(`/colaboraciones/calendario?anyo=${this.anyo}&mes=${this.mes}&autor=${estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica"}`);
        dias = data.dias || {};
      } catch (e) {
        cont.innerHTML = `<p style="color:var(--danger);padding:1rem;">No se pudo cargar el calendario.</p>`;
        return;
      }

      const hoy = app.calendario.hoyISO();
      const primero = new Date(this.anyo, this.mes - 1, 1);
      const offset = (primero.getDay() + 6) % 7; // semana que empieza en lunes
      const diasEnMes = new Date(this.anyo, this.mes, 0).getDate();

      let celdas = "";
      for (let i = 0; i < offset; i++) celdas += `<div class="cal-celda cal-vacia"></div>`;
      for (let d = 1; d <= diasEnMes; d++) {
        const fecha = `${this.anyo}-${String(this.mes).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
        const items = dias[fecha] || [];
        const pasado = fecha < hoy;
        if (items.length > 0 && !pasado) {
          const ciudades = [...new Set(items.map(x => x.ciudad).filter(Boolean))].join(", ");
          const ids = items.map(x => x.id);
          celdas += `<div class="supcal-dia" title="${utils.escapeHtml(ciudades)}" onclick="app.colaboracionesCalendario.irADia([${ids.join(",")}])">
            <span class="supcal-num">${d}</span>
            <span class="supcal-badge">${items.length}</span>
          </div>`;
        } else {
          celdas += `<div class="cal-celda supcal-vacio${pasado ? " cal-pasado" : ""}">${d}</div>`;
        }
      }

      cont.innerHTML = `
        <div class="supcal-widget">
          <div class="cal-cabecera">
            <button data-tooltip="Mes anterior" type="button" class="cal-nav" onclick="app.colaboracionesCalendario.cambiarMes(-1)">‹</button>
            <strong>${app.calendario.NOMBRES_MES[this.mes - 1]} ${this.anyo}</strong>
            <button data-tooltip="Mes siguiente" type="button" class="cal-nav" onclick="app.colaboracionesCalendario.cambiarMes(1)">›</button>
          </div>
          <div class="cal-rejilla cal-semana">${app.calendario.DIAS_SEMANA.map(x => `<div class="cal-celda cal-nombre-dia">${x}</div>`).join("")}</div>
          <div class="cal-rejilla">${celdas}</div>
          <p class="cal-resumen">Haz clic en un día para ver qué colaboraciones caen ese día de la semana.</p>
        </div>`;
    }
  },

  // ============================================
  // Módulo: Suplencias (matching de dentistas disponibles)
  // ============================================

  suplencias: {
    // Muestra los dentistas cuya disponibilidad, ciudad y especialidad casan con
    // esta suplencia (solo lo ve la clínica dueña).
    async verDisponibles(pubId, titulo) {
      const body = document.getElementById("disponiblesBody");
      document.getElementById("disponiblesTitle").textContent = `Disponibles · ${titulo}`;
      body.innerHTML = `<p style="color:var(--gray-500);">Buscando dentistas disponibles…</p>`;
      document.getElementById("modalDisponibles").classList.add("active");

      let dentistas = [];
      try {
        const data = await utils.request(`/suplencias/${pubId}/dentistas-disponibles`);
        dentistas = data.dentistas || [];
      } catch (error) {
        body.innerHTML = `<p style="color:var(--danger);">${utils.escapeHtml(error.message)}</p>`;
        return;
      }

      if (dentistas.length === 0) {
        body.innerHTML = utils.vacioHtml("calendar-dots", "Aún no hay dentistas disponibles para estos días", "Aparecerán aquí cuando un dentista de la zona marque su disponibilidad en alguno de los días de la suplencia.");
        return;
      }

      body.innerHTML = app.perfiles.disponiblesHtml(dentistas, f => utils.formatearDia(f));
    }
  },

  // ============================================
  // Módulo: Colaboraciones (matching de dentistas disponibles por día de la semana)
  // ============================================

  colaboraciones: {
    // Mismo patrón que app.suplencias.verDisponibles, pero casando por día de la
    // semana + turno (disponibilidad semanal) en vez de fechas concretas. Solo tiene
    // sentido, y solo lo ve, la clínica dueña de una colaboración publicada por ella.
    async verDisponibles(pubId, titulo) {
      const body = document.getElementById("disponiblesBody");
      document.getElementById("disponiblesTitle").textContent = `Disponibles · ${titulo}`;
      body.innerHTML = `<p style="color:var(--gray-500);">Buscando dentistas disponibles…</p>`;
      document.getElementById("modalDisponibles").classList.add("active");

      let dentistas = [];
      try {
        const data = await utils.request(`/colaboraciones/${pubId}/dentistas-disponibles`);
        dentistas = data.dentistas || [];
      } catch (error) {
        body.innerHTML = `<p style="color:var(--danger);">${utils.escapeHtml(error.message)}</p>`;
        return;
      }

      if (dentistas.length === 0) {
        body.innerHTML = utils.vacioHtml("calendar-dots", "Aún no hay dentistas disponibles para estos días", "Aparecerán aquí cuando un dentista de la zona marque su disponibilidad semanal en alguno de los días de la colaboración.");
        return;
      }

      body.innerHTML = app.perfiles.disponiblesHtml(dentistas, dc => utils.formatearDiaSemana(dc));
    }
  },

  // ============================================
  // Módulo: Notificaciones in-app (campana)
  // ============================================

  notificaciones: {
    _maxIdVisto: null, // para mostrar un toast solo de las que llegan nuevas
    _lista: [],
    _resaltadas: null, // ids que estaban sin leer al abrir el panel (ver togglePanel)

    // Consulta el estado (lo llama el latido de polling). Actualiza el badge y,
    // si han llegado notificaciones nuevas desde la última vez, muestra un toast.
    async actualizar() {
      if (!estadoApp.usuario) return;
      const quien = estadoApp.usuario.id;
      let data;
      try {
        data = await utils.request("/notificaciones");
      } catch (e) { return; }
      if (estadoApp.usuario?.id !== quien) return; // ha cambiado de cuenta mientras tanto

      this._lista = data.notificaciones || [];
      const badge = document.getElementById("notifBadge");
      if (badge) app.navegacion.contador([badge], data.noLeidas);

      // Toast de las nuevas (salvo en la primera carga de la sesión, o si hay una ventana
      // abierta: taparía el chat o lo que se esté escribiendo; el número ya sale en la campana)
      const maxId = this._lista.length ? Math.max(...this._lista.map(n => n.id)) : 0;
      if (this._maxIdVisto !== null && maxId > this._maxIdVisto && !document.querySelector(".modal.active")) {
        const nuevas = this._lista.filter(n => n.id > this._maxIdVisto && !n.leido);
        if (nuevas.length === 1) {
          utils.mostrarAlerta(`${nuevas[0].titulo}`, "info");
        } else if (nuevas.length > 1) {
          utils.mostrarAlerta(`Tienes ${nuevas.length} notificaciones nuevas`, "info");
        }
      }
      this._maxIdVisto = maxId;

      // Si el panel está abierto, refrescar la lista
      if (document.getElementById("notifPanel")?.style.display === "block") {
        this.render();
      }
    },

    togglePanel() {
      const panel = document.getElementById("notifPanel");
      if (!panel) return;
      const abierto = panel.style.display === "block";
      if (abierto) {
        panel.style.display = "none";
        this._resaltadas = null; // al volver a abrir ya no serán "nuevas"
      } else {
        // Cuáles estaban sin leer AL ABRIR. Se guardan aparte porque justo después se
        // marcan todas como leídas para quitar el contador, y el refresco automático
        // relee del servidor: sin esto se repintarían como leídas al instante y no
        // daría tiempo a ver cuáles eran las nuevas, que es justo para lo que se abre.
        this._resaltadas = new Set(this._lista.filter(n => !n.leido).map(n => n.id));
        this.render();
        panel.style.display = "block";
        if (this._lista.some(n => !n.leido)) this.marcarTodasLeidas();
      }
    },

    render() {
      const cont = document.getElementById("notifLista");
      if (!cont) return;
      if (!this._lista.length) {
        cont.innerHTML = utils.vacioHtml("bell", "No tienes notificaciones", "Aquí verás tus postulaciones, mensajes y avisos.");
        return;
      }
      cont.innerHTML = this._lista.map(n => {
        const enlaceAttr = n.enlace
          ? ` onclick="app.notificaciones.abrir(${n.id}, '${utils.escapeHtml(String(n.enlace)).replace(/'/g, "\\'")}')"`
          : "";
        // Se resalta lo que no está leído y también lo que llegó sin leer a esta
        // apertura del panel, aunque ya se haya marcado en el servidor
        const sinLeer = !n.leido || this._resaltadas?.has(n.id);
        const clases = `notif-item${sinLeer ? " notif-no-leida" : ""}`;
        // Solo lo ya leído de verdad en el servidor se puede devolver a no leído; lo
        // resaltado por _resaltadas ya se envió como leído al abrir el panel.
        const marcarNoLeidaBtn = n.leido
          ? `<button type="button" class="notif-marcar-no-leida" onclick="event.stopPropagation(); app.notificaciones.marcarNoLeida(${n.id});" data-tooltip="Marcar como no leída">○</button>`
          : "";
        return `<div class="${clases}"${enlaceAttr}>
          <div style="display:flex; gap:0.5rem; align-items:baseline; justify-content:space-between;">
            <div style="display:flex; gap:0.5rem; align-items:baseline;">
              ${sinLeer ? `<span class="notif-punto">●</span>` : ""}
              <strong class="notif-titulo">${utils.escapeHtml(n.titulo)}</strong>
            </div>
            ${marcarNoLeidaBtn}
          </div>
          ${n.cuerpo ? `<p class="notif-cuerpo">${utils.escapeHtml(n.cuerpo)}</p>` : ""}
          <p class="notif-fecha">${utils.formatearFecha(n.creado_en)}</p>
        </div>`;
      }).join("");
    },

    abrir(id, enlace) {
      // Marca esa notificación como leída y lleva a donde se resuelve lo que anuncia
      utils.request("/notificaciones/leer", { method: "PUT", body: JSON.stringify({ id }) }).catch(() => {});
      document.getElementById("notifPanel").style.display = "none";
      // La fecha viaja con el enlace: los avisos antiguos no guardaron a qué elemento
      // se referían, y con ella se puede reconstruir (ver app.rutas.abrirChat).
      const notif = (this._lista || []).find(n => n.id === id);
      app.rutas.ir(enlace, { fecha: notif?.creado_en });
    },

    async marcarTodasLeidas() {
      try {
        await utils.request("/notificaciones/leer", { method: "PUT", body: JSON.stringify({}) });
      } catch (e) { /* ignorar */ }
      this._lista = this._lista.map(n => ({ ...n, leido: 1 }));
      const badge = document.getElementById("notifBadge");
      if (badge) app.navegacion.contador([badge], 0);
      this.render();
    },

    async marcarNoLeida(id) {
      try {
        await utils.request("/notificaciones/no-leer", { method: "PUT", body: JSON.stringify({ id }) });
      } catch (e) { return; }
      this._lista = this._lista.map(n => n.id === id ? { ...n, leido: 0 } : n);
      const badge = document.getElementById("notifBadge");
      const noLeidas = this._lista.filter(n => !n.leido).length;
      if (badge) app.navegacion.contador([badge], noLeidas);
      this.render();
    }
  },

  // ============================================
  // Módulo: Rutas (enlaces internos de las notificaciones)
  // ============================================
  //
  // Una notificación sirve de poco si no lleva a donde se resuelve lo que anuncia.
  // El backend guarda en cada una un `enlace` con uno de los destinos de abajo y
  // este módulo lo traduce a la pantalla correspondiente.
  //
  // Son destinos internos, no URLs: la app es de una sola página y el estado vive
  // en memoria, así que "navegar" es abrir el modal o la lista que toca.

  rutas: {
    // `contexto` trae datos de la propia notificación (por ahora su fecha) que sirven
    // para reconstruir a qué se refería cuando el enlace no lo dice.
    async ir(enlace, contexto = {}) {
      if (!enlace || typeof enlace !== "string") return;
      // Los enlaces de los correos dicen para qué cuenta son ("#chat=12&cuenta=3")
      const cuenta = Number(enlace.match(/&cuenta=(\d+)$/)?.[1]) || null;
      const destino = enlace.replace(/^#/, "").replace(/&cuenta=\d*$/, "");
      const [nombre, argumento] = destino.split("=");
      const esClinica = estadoApp.tipoUsuario === "clinica";

      // Estos destinos son privados: si el enlace llega por email y en este
      // navegador no hay sesión iniciada, mejor decirlo claramente que dejar que la
      // función de turno reviente contra `estadoApp.usuario.id` (null) y muestre un
      // error de JavaScript en vez de un aviso legible.
      const REQUIERE_SESION = [
        "chat", "chat-perfil", "candidatura", "contacto",
        "postulaciones-recibidas", "mis-postulaciones",
        "dentistas-potenciales", "clinicas-potenciales", "perfil", "mis-publicaciones", "valorar"
      ];
      if (REQUIERE_SESION.includes(nombre) && !estadoApp.usuario) {
        this.pendiente = enlace;
        utils.mostrarAlerta("Inicia sesión y te llevamos directamente.", "info");
        return;
      }

      // Aviso de otra cuenta. En los correos anteriores a `cuenta` se nota en el chat: el
      // enlace lleva a quien escribió, y quien ha entrado es justo esa persona.
      const chatConmigo = ["chat", "chat-perfil"].includes(nombre)
        && Number(String(argumento || "").split("-").pop()) === estadoApp.usuario?.id;
      if (REQUIERE_SESION.includes(nombre) && ((cuenta && cuenta !== estadoApp.usuario.id) || chatConmigo)) {
        return await this.cambiarDeCuenta(enlace);
      }

      try {
        switch (nombre) {
          case "publicacion":
            return await this.abrirPublicacion(argumento);
          case "chat":
          // Notificaciones anteriores al hilo único: "#chat=<publicacion>-<persona>"
          // y "#chat-perfil=<contacto>-<persona>". En ambas el interlocutor es el
          // último segmento, que es lo único que hace falta ahora.
          case "chat-perfil":
            return await this.abrirChat(argumento, contexto);
          // Estas dos listas existen para los dos roles, pero con nombre y función
          // distintos: quien mira decide cuál toca. Una misma notificación ("tienes
          // una nueva postulación") le llega tanto a la clínica en su oferta como al
          // dentista en su solicitud, así que el enlace no puede fijar la función.
          case "candidatura":
            return await this.abrirCandidatura(argumento, esClinica);
          case "contacto":
            return await this.abrirContacto(argumento);
          // Aviso de un reenvío por "Enviar Mail": el mensaje solo existe en el
          // correo que ya se le mandó (no hay solicitud pendiente que aceptar
          // en la app), así que aquí no se navega a ningún sitio, solo se recuerda.
          case "correo-recibido":
            return app.modal.mostrarAvisoInfo("Tienes ese mensaje en tu correo.", "Nuevo mensaje");
          case "postulaciones-recibidas":
            return esClinica
              ? await app.stats.mostrarCandidatosInteresados()
              : await app.stats.mostrarPostulacionesRecibidas();
          case "mis-postulaciones":
            return esClinica
              ? await app.stats.mostrarMisPostulacionesDentistas()
              : await app.stats.mostrarMisPostulaciones();
          case "dentistas-potenciales":
            return await app.stats.mostrarPosiblesCandidatos();
          case "clinicas-potenciales":
            return await app.stats.mostrarClinicasPotenciales();
          case "suplencias":
            return await this.abrirSuplencias(argumento);
          case "colaboraciones":
            return await this.abrirColaboraciones(argumento);
          case "publicaciones":
            return await this.abrirPublicaciones(argumento);
          case "valorar":
            return await app.resenyas.abrirPorEnlace(argumento);
          case "perfil":
            return this.abrirPerfil(argumento);
          case "mis-publicaciones":
            return app.filtros.mostrarMisPublicaciones(document.getElementById("btnPublicaciones"));
          default:
            // Enlace desconocido (p. ej. de una versión anterior): no romper nada
            console.warn("Enlace de notificación no reconocido:", enlace);
        }
      } catch (e) {
        console.error("No se pudo abrir el enlace de la notificación:", e);
        // Lo más habitual es que aquello de lo que avisaba ya no exista (se retiró la
        // publicación, se borró la cuenta). Merece un mensaje que lo diga, no un
        // error genérico que deje al usuario sin saber si el fallo es suyo.
        utils.mostrarAlerta(
          this.noExiste(nombre) || "Eso de lo que te avisábamos ya no está disponible",
          "info"
        );
      }
    },

    // El enlace es de otra cuenta: se ofrece entrar con ella y, al entrar, se sigue
    async cambiarDeCuenta(enlace) {
      const cambiar = await utils.confirmar(
        `Este aviso es para otra cuenta, y ahora has entrado como «${estadoApp.usuario.nombre}». Entra con la cuenta que recibió el correo para verlo.`,
        "Cambiar de cuenta"
      );
      if (!cambiar) return;
      app.auth.logout("Entra con la cuenta que recibió el correo y te llevamos directamente.", "info");
      this.pendiente = enlace;
    },

    // Enlace que pedía sesión: se sigue en cuanto la persona entra o se registra
    pendiente: null,

    seguirPendiente() {
      const enlace = this.pendiente;
      this.pendiente = null;
      if (enlace) return this.ir(enlace);
    },

    // "Postularme" desde la página pública de una oferta (la que sale en Google): con
    // sesión se abre la oferta; sin ella, primero la ventana del dentista
    postular(id) {
      if (estadoApp.usuario) return this.ir(`#publicacion=${id}`);
      this.pendiente = `#publicacion=${id}`;
      app.modal.abrirAuthCandidato();
    },

    // "Mi perfil" en una pestaña (los recordatorios de completar el perfil):
    // #perfil=datos | empleo | suplencias | colaboraciones
    abrirPerfil(pestanya) {
      const boton = { datos: "tabDatos", empleo: "tabEmpleo", suplencias: "tabSuplencias", colaboraciones: "tabColaboraciones" }[pestanya] || "tabDatos";
      app.modal.abrirPerfil();
      setTimeout(() => document.getElementById(boton)?.click(), 200);
    },

    // Qué decir cuando el destino de una notificación ya no existe. Las publicaciones de
    // las que avisa una notificación son de la otra parte: ofertas para un dentista,
    // solicitudes para una clínica.
    noExiste(nombre) {
      const ajena = utils.nombreAjenas(), ajenas = utils.nombreAjenas(true);
      return {
        publicacion: `Esa ${ajena} ya no está disponible: puede que la hayan retirado`,
        candidatura: "Esa postulación ya no está disponible",
        contacto: "Esa solicitud de contacto ya no está disponible",
        valorar: "Esa valoración ya no está disponible",
        chat: "Esa conversación ya no está disponible",
        "chat-perfil": "Esa conversación ya no está disponible",
        suplencias: "Esas suplencias ya no están disponibles",
        colaboraciones: "Esas colaboraciones ya no están disponibles",
        publicaciones: `Esas ${ajenas} ya no están disponibles`
      }[nombre];
    },

    // Las suplencias de las que hablaba la notificación, en un modal.
    //
    // Antes esto cambiaba el listado de la página principal, y ese listado queda muy
    // por debajo del pliegue: el usuario pulsaba y se quedaba mirando la portada sin
    // ver que algo había cambiado más abajo. Un modal se ve siempre, y además deja
    // esta notificación igual que las demás (todas abren algo encima).
    async abrirSuplencias(ids) {
      const url = ids ? `/publicaciones?ids=${encodeURIComponent(ids)}` : "/publicaciones?tipo=suplencia";
      const suplencias = await utils.request(url);

      if (!suplencias || suplencias.length === 0) {
        utils.mostrarAlerta(this.noExiste("suplencias"), "info");
        return;
      }
      if (suplencias.length === 1) {
        return app.modal.abrirDetalleConManejo(suplencias[0]);
      }

      await app.publicaciones.mostrarEnModal(suplencias, `Suplencias que encajan contigo (${suplencias.length})`);
    },

    // Las colaboraciones de las que hablaba la notificación, mismo patrón que abrirSuplencias.
    async abrirColaboraciones(ids) {
      const url = ids ? `/publicaciones?ids=${encodeURIComponent(ids)}` : "/publicaciones?tipo=colaboracion";
      const colaboraciones = await utils.request(url);

      if (!colaboraciones || colaboraciones.length === 0) {
        utils.mostrarAlerta(this.noExiste("colaboraciones"), "info");
        return;
      }
      if (colaboraciones.length === 1) {
        return app.modal.abrirDetalleConManejo(colaboraciones[0]);
      }

      await app.publicaciones.mostrarEnModal(colaboraciones, `Colaboraciones que encajan contigo (${colaboraciones.length})`);
    },

    // Las ofertas o solicitudes de las que hablaba la notificación (publicaciones
    // normales, no suplencias ni colaboraciones), mismo patrón que abrirSuplencias.
    async abrirPublicaciones(ids) {
      const publicaciones = await utils.request(`/publicaciones?ids=${encodeURIComponent(ids)}`);

      if (!publicaciones || publicaciones.length === 0) {
        utils.mostrarAlerta(this.noExiste("publicaciones"), "info");
        return;
      }
      if (publicaciones.length === 1) {
        return app.modal.abrirDetalleConManejo(publicaciones[0]);
      }

      await app.publicaciones.mostrarEnModal(publicaciones,
        `${utils.capitalizar(utils.nombreAjenas(true))} que encajan contigo (${publicaciones.length})`);
    },

    // Una postulación concreta. Se reutilizan las listas que ya existen (traen todos
    // los campos que pide el detalle) y encima se abre la ficha del elemento: así la
    // notificación lleva a la candidatura de la que hablaba, no a un listado donde
    // haya que buscarla. Si ya no está (publicación cerrada, candidatura retirada),
    // se deja al menos la lista abierta en vez de no hacer nada.
    async abrirCandidatura(id, esClinica) {
      const candidaturaId = String(id);
      const uid = estadoApp.usuario.id;

      // Una candidatura puede ser de dos naturalezas para la misma persona: recibida
      // (alguien se postuló a MI publicación) o enviada (yo me postulé a la de otro).
      // Y los dos roles pueden estar en ambas situaciones: una clínica se postula a
      // la solicitud de un dentista, y un dentista recibe postulaciones en la suya.
      // Por eso se busca en las dos listas en vez de decidirlo por el rol, que era el
      // error: al dentista solo se le miraban las enviadas, así que un aviso de
      // postulación recibida no encontraba nada y acababa mostrando un listado.
      const urlRecibidas = esClinica
        ? `/stats/candidatos-interesados-lista/${uid}`
        : `/stats/postulaciones-recibidas-dentista-lista/${uid}`;

      const [recibidas, enviadas] = await Promise.all([
        utils.requestOpcional(urlRecibidas),
        utils.requestOpcional(`/stats/mis-postulaciones-lista/${uid}`)
      ]);

      // Ojo: las funciones de lista son async y pintan al terminar, así que no se
      // puede abrir el detalle "encima" de una lista lanzada sin await: el pintado de
      // la lista llegaría después y lo borraría. O detalle, o lista.
      const recibida = (recibidas || []).find(x => String(x.id) === candidaturaId);
      if (recibida) {
        return app.stats.mostrarDetallePostulacion(
          recibida.id, recibida.nombre, recibida.email, recibida.ciudad || "",
          recibida.direccion || "", recibida.codigo_postal || "", recibida.estado,
          recibida.mensaje || ""
        );
      }

      // Cuando quien abre el enlace es quien se postuló (no el dueño de la
      // publicación), lo suyo es dejarle donde puede actuar sobre ella —"Mis
      // Postulaciones" (el Kanban), con la tarjeta resaltada— en vez de un simple
      // resumen sin ningún botón.
      const enviada = (enviadas || []).find(x => String(x.id) === candidaturaId);
      if (enviada) {
        app.modal.cerrarTodosModales();
        await app.filtros.mostrarKanban();
        const tarjeta = document.getElementById(`candidatura-${candidaturaId}`);
        if (tarjeta) {
          tarjeta.scrollIntoView({ block: "center" });
          tarjeta.classList.add("resaltado");
          setTimeout(() => tarjeta.classList.remove("resaltado"), 2500);
        }
        return;
      }

      // No aparece en ninguna de las dos: la publicación se retiró o la candidatura
      // se deshizo. Se dice claramente y se deja el listado por si quiere mirar.
      utils.mostrarAlerta(this.noExiste("candidatura"), "info");
      if (esClinica) return await app.stats.mostrarListaCandidatos(recibidas || [], "Postulaciones Recibidas");
      return await app.stats.mostrarListaPostulaciones(enviadas || [], "Postulaciones a Clínicas");
    },

    // Una solicitud de contacto concreta: se abre la bandeja y se resalta la tarjeta
    // de esa solicitud, que es donde se acepta o se rechaza.
    async abrirContacto(id) {
      await app.chat.abrir();
      await new Promise(r => setTimeout(r, 300));
      const tarjeta = document.getElementById(`contacto-${id}`);
      // Si no está, es que ya se aceptó o se rechazó: la bandeja queda abierta, pero
      // conviene decir por qué no se resalta nada.
      if (!tarjeta) {
        utils.mostrarAlerta("Esa solicitud de contacto ya está respondida", "info");
        return;
      }
      tarjeta.scrollIntoView({ block: "center" });
      tarjeta.classList.add("resaltado");
      setTimeout(() => tarjeta.classList.remove("resaltado"), 2500);
    },

    // La publicación puede haberse borrado desde que se envió la notificación
    async abrirPublicacion(id, soloVer = false) {
      const publicacion = await utils.request(`/publicaciones/${encodeURIComponent(id)}`);
      // Si se viene de la lista de suplencias, hay que cerrarla: el detalle se abriría
      // por debajo y parecería que el botón no hace nada.
      document.getElementById("modalInteresados")?.classList.remove("active");
      app.modal.abrirDetalleConManejo(publicacion, soloVer);
    },

    // `argumento` es "publicacionId-otroId". El nombre del interlocutor no viaja en
    // el enlace: se busca en la lista de conversaciones, que ya lo trae. Si no está
    // (conversación aún sin mensajes), se abre la bandeja y que elija.
    // El interlocutor es el último segmento del argumento, así funcionan tanto los
    // enlaces nuevos ("#chat=48") como los antiguos ("#chat=53-48"). Sin argumento
    // se abre la bandeja, que es lo que quieren las notificaciones de contacto.
    async abrirChat(argumento, contexto = {}) {
      if (!estadoApp.usuario) {
        utils.mostrarAlerta("Debes iniciar sesión", "error");
        return;
      }

      const partes = String(argumento || "").split("-").filter(Boolean);
      let otroId = partes[partes.length - 1];

      // Los avisos anteriores a que se guardara el destinatario solo dicen "#chat".
      // Con la fecha de la notificación se reconstruye: el aviso se crea justo
      // después del hecho, así que es la conversación cuyo último mensaje cae junto a
      // esa fecha. Sin esto acabas en la bandeja teniendo que buscar tú.
      if (!otroId && contexto.fecha) {
        otroId = await this.conversacionPorFecha(contexto.fecha);

        // Puede que no fuera un mensaje sino una solicitud de contacto: ahí todavía
        // no hay conversación, así que se abre la bandeja pero señalando cuál es.
        // Le pasa sobre todo a los dentistas, que son quienes las reciben.
        if (!otroId) {
          const contactoId = await this.contactoPorFecha(contexto.fecha);
          if (contactoId) return await this.abrirContacto(contactoId);
        }
      }

      // Sin manera de saber a qué se refería, la bandeja es lo correcto.
      if (!otroId) return await app.chat.abrir();

      app.modal.cerrarTodosModales();
      document.getElementById("modalChat").classList.add("active");
      await app.chat.abrirConversacion(parseInt(otroId, 10));
      app.chat.iniciarPolling();
    },

    // Conversación cuyo último mensaje es el más cercano a `fecha` sin pasarse. Se
    // exige que caiga dentro de una hora: si no hay nada cerca es que esa
    // conversación ya no existe, y vale más la bandeja que abrir una cualquiera.
    async conversacionPorFecha(fecha) {
      const objetivo = new Date(String(fecha).replace(" ", "T") + "Z").getTime();
      if (!Number.isFinite(objetivo)) return null;

      const data = await utils.requestOpcional("/chat/conversaciones");
      let mejor = null;
      let mejorDistancia = Infinity;

      (data?.conversaciones || []).forEach(c => {
        if (!c.ultima_fecha) return;
        const t = new Date(String(c.ultima_fecha).replace(" ", "T") + "Z").getTime();
        if (!Number.isFinite(t)) return;
        const distancia = Math.abs(objetivo - t);
        if (distancia < mejorDistancia) {
          mejorDistancia = distancia;
          mejor = c.otro_id;
        }
      });

      return mejorDistancia <= 3600000 ? mejor : null;
    },

    // Lo mismo para las solicitudes de contacto recibidas: la que se creó junto a la
    // fecha del aviso. Misma tolerancia de una hora y mismo criterio: si no hay nada
    // cerca, no se señala ninguna.
    async contactoPorFecha(fecha) {
      const objetivo = new Date(String(fecha).replace(" ", "T") + "Z").getTime();
      if (!Number.isFinite(objetivo)) return null;

      const data = await utils.requestOpcional("/contactos-perfil");
      let mejor = null;
      let mejorDistancia = Infinity;

      (data?.recibidos || []).forEach(c => {
        const t = new Date(String(c.creado_en).replace(" ", "T") + "Z").getTime();
        if (!Number.isFinite(t)) return;
        const distancia = Math.abs(objetivo - t);
        if (distancia < mejorDistancia) {
          mejorDistancia = distancia;
          mejor = c.id;
        }
      });

      return mejorDistancia <= 3600000 ? mejor : null;
    }
  },

  // ============================================
  // Módulo: Onboarding (primeros pasos para activarse)
  // ============================================

  onboarding: {
    _dismissKey() { return `onboarding_oculto_${estadoApp.usuario ? estadoApp.usuario.id : "x"}`; },

    async refrescar() {
      const card = document.getElementById("onboardingCard");
      if (!card || !estadoApp.usuario) return;
      const pildora = document.getElementById("onboardingPildora");
      const quitar = () => { card.style.display = "none"; pildora.style.display = "none"; this.abierta = false; };
      if (localStorage.getItem(this._dismissKey()) === "1") return quitar();

      let data;
      try { data = await utils.request("/onboarding"); } catch (e) { return; }
      if (!data || data.completado) return quitar();

      this.render(data.pasos || []);
      pildora.style.display = "";
      card.style.display = this.abierta ? "block" : "none";
    },

    // Plegada en una píldora junto al saludo ("Primeros pasos 2 de 4"): así las ofertas
    // se ven sin bajar. Se abre y se cierra al pulsarla.
    abierta: false,
    alternar() {
      this.abierta = !this.abierta;
      document.getElementById("onboardingCard").style.display = this.abierta ? "block" : "none";
      document.getElementById("onboardingPildora").setAttribute("aria-expanded", this.abierta);
    },

    render(pasos) {
      const card = document.getElementById("onboardingCard");
      const total = pasos.length;
      const hechos = pasos.filter(p => p.hecho).length;
      const pct = total ? Math.round((hechos / total) * 100) : 0;
      document.getElementById("onboardingPildora").innerHTML =
        `<span>Primeros pasos</span><span class="onboarding-barra"><i style="width:${pct}%"></i></span><strong>${hechos} de ${total}</strong>`;

      const filas = pasos.map(p => `
        <div style="display:flex; align-items:flex-start; gap:0.6rem; padding:0.6rem 0; border-top:1px solid var(--primary-100);">
          <span style="font-size:1.1rem; line-height:1.4;">${p.hecho ? ico('check-circle') : ico('circle')}</span>
          <div style="flex:1;">
            <strong style="font-size:max(var(--letra-s), 0.92rem); ${p.hecho ? "text-decoration:line-through; color:var(--gray-500);" : "color:var(--primary-dark);"}">${utils.escapeHtml(p.titulo)}${p.opcional ? ` <span style="font-weight:normal; color:var(--gray-500); font-size:max(var(--letra-xs), 0.78rem);">(opcional)</span>` : ""}</strong>
            <p style="margin:0.15rem 0 0; color:var(--gray-500); font-size:max(var(--letra-xs), 0.82rem); line-height:1.4;">${utils.escapeHtml(p.descripcion)}</p>
          </div>
          ${p.hecho ? "" : `<button data-tooltip="Completar este paso" class="btn-primary btn-small" onclick="app.onboarding.ejecutar('${p.accion}')" style="white-space:nowrap;">Hacer</button>`}
        </div>`).join("");

      card.innerHTML = `
        <div style="background:linear-gradient(135deg,var(--primary-50),var(--primary-50)); border:1px solid var(--primary-200); border-radius:12px; padding:1.1rem 1.3rem; margin-bottom:1.5rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:1rem;">
            <strong style="color:var(--primary-dark); font-size:1.05rem;">${ico('rocket-launch')} Primeros pasos</strong>
            <div style="display:flex; align-items:center; gap:0.8rem;">
              <button data-tooltip="Ocultar los primeros pasos" onclick="app.onboarding.ocultar()" style="background:none; border:none; color:var(--gray-500); cursor:pointer; font-size:max(var(--letra-xs), 0.82rem);">Ocultar</button>
            </div>
          </div>
          ${filas}
        </div>`;
    },

    ocultar() {
      localStorage.setItem(this._dismissKey(), "1");
      document.getElementById("onboardingCard").style.display = "none";
      document.getElementById("onboardingPildora").style.display = "none";
      this.abierta = false;
    },

    // Abre la acción asociada al paso
    ejecutar(accion) {
      const abrirPerfilEn = (tabBtnId) => {
        app.modal.abrirPerfil();
        setTimeout(() => document.getElementById(tabBtnId)?.click(), 200);
      };
      switch (accion) {
        case "perfil": app.modal.abrirPerfil(); break;
        case "disponibilidad": abrirPerfilEn("tabSuplencias"); break;
        case "compatibilidad": abrirPerfilEn("tabCompatibilidad"); break;
        // Las sedes ya no tienen pestaña propia: están dentro de "Mis datos"
        case "sedes": abrirPerfilEn("tabDatos"); break;
        case "publicar": app.modal.abrirPublicar(); break;
        case "explorar": document.getElementById("filtros")?.scrollIntoView({ behavior: "smooth", block: "start" }); break;
      }
    }
  },

  // ============================================
  // Módulo: Auth
  // ============================================

  auth: {
    async loginEmpresa() {
      const email = document.getElementById("loginEmailEmp").value;
      const password = document.getElementById("loginPasswordEmp").value;

      if (!email) {
        utils.mostrarAlerta("Por favor ingresa tu email", "error");
        return;
      }

      try {
        const response = await utils.request("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password })
        });

        if (response.usuario.tipo !== 'clinica') {
          utils.mostrarAlerta("Este usuario no es una clínica", "error");
          return;
        }

        estadoApp.token = response.token;
        estadoApp.usuario = response.usuario;
        estadoApp.tipoUsuario = 'clinica';

        localStorage.setItem("token", response.token);
        localStorage.setItem("usuario", JSON.stringify(response.usuario));
        localStorage.setItem("tipoUsuario", 'clinica');

        if (!app.rutas.pendiente) utils.mostrarAlerta("¡Sesión iniciada!", "success"); // con un enlace pendiente, lo taparía
        app.modal.cerrarAuthEmpresa();
        app.ui.mostrarPlataforma();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async registroEmpresa() {
      const nombre = document.getElementById("regNombreEmp").value;
      const email = document.getElementById("regEmailEmp").value;
      const password = document.getElementById("regPasswordEmp").value;
      const direccion = document.getElementById("regDireccionEmp").value;
      const codigo_postal = document.getElementById("regCodigoPostalEmp").value;
      const pais = document.getElementById("regPaisEmp").value;
      const telefono = document.getElementById("regMovilEmp").value;

      if (!nombre || !email || !direccion || !codigo_postal || !telefono) {
        utils.mostrarAlerta("Por favor completa todos los campos obligatorios", "error");
        return;
      }

      // La ciudad tiene que ser un municipio de la lista: así se puede situar en el mapa
      const municipio = app.ciudades.resolver(document.getElementById("regCiudadEmp").value, document.getElementById("regProvinciaEmp").value);
      if (!municipio) {
        utils.mostrarAlerta("Elige tu ciudad de la lista", "error");
        return;
      }

      if (!password || password.length < 8) {
        utils.mostrarAlerta("La contraseña debe tener al menos 8 caracteres", "error");
        return;
      }

      if (!document.getElementById("regTerminosEmp").checked) {
        utils.mostrarAlerta("Debes aceptar la política de privacidad y los términos de uso", "error");
        return;
      }

      try {
        const response = await utils.request("/auth/registro", {
          method: "POST",
          body: JSON.stringify({ nombre, email, password, tipo: 'clinica', telefono, direccion, codigo_postal, pais, ciudad: municipio.m, provincia: municipio.p, aceptaTerminos: true, invitacion: app.invitaciones.codigo() })
        });

        estadoApp.token = response.token;
        estadoApp.usuario = response.usuario;
        estadoApp.tipoUsuario = 'clinica';

        localStorage.setItem("token", response.token);
        localStorage.setItem("usuario", JSON.stringify(response.usuario));
        localStorage.setItem("tipoUsuario", 'clinica');

        app.invitaciones.olvidar();
        utils.mostrarAlerta("¡Registro exitoso!", "success");
        app.modal.cerrarAuthEmpresa();
        app.ui.mostrarPlataforma();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async loginCandidato() {
      const email = document.getElementById("loginEmailCand").value;
      const password = document.getElementById("loginPasswordCand").value;

      if (!email) {
        utils.mostrarAlerta("Por favor ingresa tu email", "error");
        return;
      }

      try {
        const response = await utils.request("/auth/login", {
          method: "POST",
          body: JSON.stringify({ email, password })
        });

        if (response.usuario.tipo !== 'dentista') {
          utils.mostrarAlerta("Este usuario no es un dentista", "error");
          return;
        }

        estadoApp.token = response.token;
        estadoApp.usuario = response.usuario;
        estadoApp.tipoUsuario = 'dentista';

        localStorage.setItem("token", response.token);
        localStorage.setItem("usuario", JSON.stringify(response.usuario));
        localStorage.setItem("tipoUsuario", 'dentista');

        if (!app.rutas.pendiente) utils.mostrarAlerta("¡Sesión iniciada!", "success"); // con un enlace pendiente, lo taparía
        app.modal.cerrarAuthCandidato();
        app.ui.mostrarPlataforma();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async registroCandidato() {
      const nombre = document.getElementById("regNombreCand").value;
      const email = document.getElementById("regEmailCand").value;
      const password = document.getElementById("regPasswordCand").value;
      const telefono = document.getElementById("regMovilCand").value || null;

      if (!nombre || !email) {
        utils.mostrarAlerta("Por favor completa todos los campos obligatorios", "error");
        return;
      }

      // La ciudad tiene que ser un municipio de la lista: así se puede situar en el mapa
      const municipio = app.ciudades.resolver(document.getElementById("regCiudadCand").value, document.getElementById("regProvinciaCand").value);
      if (!municipio) {
        utils.mostrarAlerta("Elige tu ciudad de la lista", "error");
        return;
      }

      if (!password || password.length < 8) {
        utils.mostrarAlerta("La contraseña debe tener al menos 8 caracteres", "error");
        return;
      }

      if (!document.getElementById("regTerminosCand").checked) {
        utils.mostrarAlerta("Debes aceptar la política de privacidad y los términos de uso", "error");
        return;
      }

      try {
        const response = await utils.request("/auth/registro", {
          method: "POST",
          body: JSON.stringify({ nombre, email, password, tipo: 'dentista', telefono, ciudad: municipio.m, provincia: municipio.p, aceptaTerminos: true, invitacion: app.invitaciones.codigo() })
        });

        estadoApp.token = response.token;
        estadoApp.usuario = response.usuario;
        estadoApp.tipoUsuario = 'dentista';

        localStorage.setItem("token", response.token);
        localStorage.setItem("usuario", JSON.stringify(response.usuario));
        localStorage.setItem("tipoUsuario", 'dentista');

        app.invitaciones.olvidar();
        utils.mostrarAlerta("¡Registro exitoso!", "success");
        app.modal.cerrarAuthCandidato();
        app.ui.mostrarPlataforma();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Recuperación de contraseña: pide el email y envía las instrucciones
    async olvidePassword(inputEmailId) {
      const prefill = inputEmailId ? document.getElementById(inputEmailId)?.value : "";
      const email = await utils.pedir("Escribe el email de tu cuenta y te enviamos un enlace para crear una contraseña nueva.", { tipo: "email", valor: prefill || "", textoBoton: "Enviar" });
      if (!email) return;

      try {
        const res = await utils.request("/auth/olvide-password", {
          method: "POST",
          body: JSON.stringify({ email: email.trim() })
        });
        utils.mostrarAlerta(res.mensaje || "Revisa tu correo", "success");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    tokenRestablecer: null,

    async restablecerPassword() {
      const password = document.getElementById("restablecerPassword").value;
      const confirma = document.getElementById("restablecerPasswordConfirma").value;

      if (password !== confirma) {
        utils.mostrarAlerta("Las contraseñas no coinciden", "error");
        return;
      }

      try {
        const res = await utils.request("/auth/restablecer-password", {
          method: "POST",
          body: JSON.stringify({ token: this.tokenRestablecer, passwordNueva: password })
        });
        document.getElementById("modalRestablecer").classList.remove("active");
        this.tokenRestablecer = null;
        utils.mostrarAlerta("" + (res.mensaje || "Contraseña actualizada"), "success");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async reenviarVerificacion() {
      try {
        const res = await utils.request("/auth/reenviar-verificacion", { method: "POST" });
        utils.mostrarAlerta(res.mensaje || "Correo reenviado", "success");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Destinos de las notificaciones por email (mismo vocabulario que app.rutas.ir,
    // el que ya traduce el enlace de una notificación de la campana): al llegar por
    // correo hace falta sesión iniciada en ese navegador para casi todos (chat,
    // candidatura, contacto…) — si no la hay, app.rutas.ir lo dice y sigue el enlace
    // en cuanto la persona entra.
    RUTAS_CORREO: [
      "chat", "chat-perfil", "candidatura", "contacto", "correo-recibido",
      "suplencias", "colaboraciones", "publicaciones", "dentistas-potenciales", "clinicas-potenciales", "perfil", "mis-publicaciones",
      "mis-postulaciones", "postulaciones-recibidas", "valorar"
    ],

    // Procesa los enlaces que llegan por correo (#verificar= / #restablecer= /
    // #confirmar-email=), el enlace público de una publicación (#publicacion=), y el
    // resto de destinos de notificación por email (#chat=, #candidatura=, etc.).
    async procesarEnlacesDeCorreo() {
      const hash = window.location.hash || "";

      const limpiarHash = () => history.replaceState(null, "", window.location.pathname + window.location.search);

      const nombre = hash.replace(/^#/, "").split(/[=&]/)[0];
      if (this.RUTAS_CORREO.includes(nombre)) {
        limpiarHash();
        return app.rutas.ir(hash);
      }

      if (nombre === "invitacion") {
        limpiarHash();
        return app.invitaciones.recibir(hash.slice("#invitacion=".length));
      }

      if (nombre === "postular") {
        limpiarHash();
        return app.rutas.postular(hash.slice("#postular=".length));
      }

      if (hash.startsWith("#publicacion=")) {
        // Enlace "Copiar Enlace": abre la ficha de la publicación en solo lectura, con
        // el único botón de "Cerrar". Funciona sin necesidad de tener cuenta.
        const id = parseInt(hash.slice("#publicacion=".length), 10);
        limpiarHash();
        app.rutas.abrirPublicacion(id, true).catch(error => {
          console.error("Error al abrir la publicación del enlace:", error);
          utils.mostrarAlerta("No se ha podido abrir el enlace: puede que ya no esté disponible", "error");
        });
      } else if (hash.startsWith("#verificar=")) {
        const token = hash.slice("#verificar=".length);
        limpiarHash();
        try {
          const res = await utils.request(`/auth/verificar-email/${encodeURIComponent(token)}`);
          utils.mostrarAlerta("" + (res.mensaje || "Email verificado"), "success");
        } catch (error) {
          utils.mostrarAlerta(error.message, "error");
        }
      } else if (hash.startsWith("#restablecer=")) {
        this.tokenRestablecer = hash.slice("#restablecer=".length);
        limpiarHash();
        document.getElementById("restablecerPassword").value = "";
        document.getElementById("restablecerPasswordConfirma").value = "";
        document.getElementById("modalRestablecer").classList.add("active");
      } else if (hash.startsWith("#confirmar-email=")) {
        const token = hash.slice("#confirmar-email=".length);
        limpiarHash();
        try {
          const res = await utils.request(`/auth/confirmar-cambio-email/${encodeURIComponent(token)}`);
          utils.mostrarAlerta("" + (res.message || "Email actualizado. Vuelve a iniciar sesión."), "success");
          // El JWT lleva el email antiguo: cerrar sesión para regenerarlo
          if (estadoApp.token) app.auth.logout();
        } catch (error) {
          utils.mostrarAlerta(error.message, "error");
        }
      }
    },

    // `motivo` permite explicar por qué se cierra la sesión cuando no la ha cerrado
    // el usuario (p. ej. token caducado). Sin él, el mensaje es el de siempre.
    logout(motivo, tipoAviso = "error") {
      app.rutas.pendiente = null;
      app.publicaciones._vistaPintada = null;
      app.ui.detenerActualizacionAutomatica();

      localStorage.removeItem("token");
      localStorage.removeItem("usuario");
      localStorage.removeItem("tipoUsuario");
      try { sessionStorage.removeItem("ciudadAplazada"); } catch (e) { /* sin sessionStorage */ }
      clearTimeout(utils._temporizadorTokenArchivos);
      estadoApp.tokenArchivos = null;
      estadoApp.token = null;
      estadoApp.usuario = null;
      estadoApp.tipoUsuario = null;

      // Limpiar formularios
      document.querySelectorAll("form").forEach(form => form.reset());

      // Cerrar y resetear el panel de notificaciones
      const notifPanel = document.getElementById("notifPanel");
      if (notifPanel) notifPanel.style.display = "none";
      app.notificaciones._maxIdVisto = null;
      app.notificaciones._lista = [];
      app.notificaciones._resaltadas = null;
      app.navegacion.cerrarMenu();

      utils.mostrarAlerta(motivo || "Sesión cerrada", motivo ? tipoAviso : "info");
      app.ui.mostrarLanding();
    },

    switchAuthTab(tab) {
      const prefix = tab.includes('Empresa') ? 'Empresa' :
                     tab.includes('Candidato') ? 'Candidato' : '';

      const modalId = prefix === 'Empresa' ? 'modalAuthEmpresa' : 'modalAuthCandidato';

      document.querySelectorAll(`#${modalId} .tab-content`).forEach(el => el.classList.remove("active"));
      document.querySelectorAll(`#${modalId} .tab-btn`).forEach(el => el.classList.remove("active"));

      document.getElementById(`tab-${tab}`).classList.add("active");
      event.target.classList.add("active");
    }
  },

  // ============================================
  // Módulo: Publicaciones
  // ============================================

  publicaciones: {
    // Lo que necesita la tarjeta de una oferta o solicitud además de ella misma: las
    // postulaciones propias (para "Postulada") y el número de candidatos de las propias.
    async contextoTarjetas() {
      let misPostulaciones = [];
      if (estadoApp.usuario) {
        try {
          const data = await utils.request("/candidaturas/mis-postulaciones");
          misPostulaciones = data.candidaturas || [];
        } catch (error) {
          console.error("Error al cargar postulaciones:", error);
        }
      }

      // Conteo de candidatos de las publicaciones propias (clínica o dentista). Se pide
      // aparte con el endpoint de solo conteo (no el de detalle, que marca las
      // candidaturas pendientes como "vista" — no queremos ese efecto solo por pintar
      // la lista, sino solo cuando de verdad se abre el modal de candidatos).
      const candidatosPorOferta = {};
      if (estadoApp.usuario) {
        try {
          const data = await utils.request(`/publicaciones/usuario/${estadoApp.usuario.id}/candidatos`);
          if (data.ofertas) {
            data.ofertas.forEach(oferta => {
              candidatosPorOferta[oferta.publicacion_id] = oferta.candidatos_count || 0;
            });
          }
        } catch (error) {
          console.error("Error al cargar candidatos:", error);
        }
      }
      return { misPostulaciones, candidatosPorOferta };
    },

    // Tarjeta de una oferta o solicitud. Es la misma en el listado, en el mapa y en las
    // ventanas de las notificaciones: se vea donde se vea, enseña lo mismo.
    // `contexto` sale de contextoTarjetas().
    tarjetaHtml(pub, { misPostulaciones = [], candidatosPorOferta = {} } = {}) {
      // Se guarda para que sus botones (Ver, Postularme) la encuentren aunque no esté
      // en el listado de la página (p. ej. una tarjeta del mapa)
      estadoApp.publicacionesVistas[pub.id] = pub;
      // Texto plano: se escapa al pintarlo (el título); escaparlo aquí también lo hacía
      // dos veces y "L'Hospitalet" salía como "L&#39;Hospitalet"
      const ciudadLabel = utils.ciudadConProvincia(pub.ciudad, pub.provincia);
      // En sus propias publicaciones, la clínica ve la SEDE (su nombre de cuenta no
      // le distingue nada si tiene varias); si la publicación no tiene sede asignada,
      // se cae al nombre de la clínica. Quien mira desde fuera sigue viendo la clínica.
      const esMia = estadoApp.usuario && parseInt(pub.usuario_id) === parseInt(estadoApp.usuario.id);
      const nombreClinica = (esMia && pub.sede_nombre) ? pub.sede_nombre : (pub.usuario_nombre || 'Clínica');
      const colabDeClinicaCard = pub.tipo === 'colaboracion' && pub.usuario_tipo === 'clinica';
      const generatedTitle = pub.tipo === 'solicitud' || (pub.tipo === 'colaboracion' && !colabDeClinicaCard)
        ? `${ciudadLabel} - ${pub.usuario_nombre || 'Dentista'}`
        : pub.tipo === 'suplencia'
          ? `Suplencia en ${ciudadLabel} - ${nombreClinica}`
          : colabDeClinicaCard
            ? `Colaboración en ${ciudadLabel} - ${nombreClinica}`
            : `${ciudadLabel} - ${nombreClinica}`;
      let tipoBadge, tipoClase;
      // Cada tarjeta dice de qué apartado es: empleo, suplencia o colaboración
      if (pub.tipo === "oferta") {
        tipoBadge = utils.etiquetaTipoPublicacion(pub); // "Oferta de empleo"
        tipoClase = "type-oferta";
      } else if (pub.tipo === "suplencia") {
        tipoBadge = `${ico('siren')} Suplencia`;
        tipoClase = "type-suplencia";
      } else if (pub.tipo === "colaboracion") {
        tipoBadge = utils.etiquetaTipoPublicacion(pub); // "Oferta/Solicitud de colaboración"
        tipoClase = "type-colaboracion";
      } else {
        // tipo: 'solicitud' (dentistas)
        tipoBadge = utils.etiquetaTipoPublicacion(pub); // "Solicitud de empleo"
        tipoClase = "type-solicitud";
      }

      // Dentista con el perfil oculto: sus solicitudes salen, pero él no está en
      // "Dentistas" ni se puede abrir su ficha; se dice para que los números no parezcan
      // un error y se entienda que solo se le contacta por aquí
      // Caducidad, solo en las propias: caducada (no sale en las búsquedas), a punto de
      // caducar (avisada) o suplencia con todos sus días ya pasados
      const suplenciaPasada = esMia && pub.tipo === "suplencia" && pub.fecha_hasta && pub.fecha_hasta < app.calendario.hoyISO();
      const caducidad = !esMia ? null
        : pub.cubierta_en ? "cubierta"
        : pub.caducada_en ? "caducada"
        : suplenciaPasada ? "dias-pasados"
        : (pub.aviso_caducidad_en && pub.tipo !== "suplencia") ? "pronto" : null;
      const caducidadBadge = {
        cubierta: `<span class="badge badge-cubierta" title="Ya no sale en las búsquedas. La sigues viendo aquí 6 meses.">${ico('check-circle')} Cubierta</span>`,
        caducada: `<span class="badge badge-caducada" title="Ya no sale en las búsquedas. Renuévala si sigue en pie.">${ico('hourglass-medium')} Caducada</span>`,
        "dias-pasados": `<span class="badge badge-caducada" title="Todos sus días ya han pasado: no sale en las búsquedas.">${ico('hourglass-medium')} Sus días ya han pasado</span>`,
        pronto: `<span class="badge badge-caduca-pronto" title="Las ofertas y solicitudes duran 6 meses. Renuévala si sigue en pie.">${ico('hourglass-medium')} Caduca pronto</span>`
      }[caducidad] || "";
      const ocultoBadge = pub.usuario_tipo === "dentista" && Number(pub.usuario_perfil_publico) === 0
        ? `<span class="badge badge-texto" title="Este dentista ha ocultado su perfil: no sale en «Dentistas» ni en el mapa y su ficha no se puede abrir. Se le contacta a través de esta solicitud.">${ico('lock-simple')} Perfil oculto</span>`
        : "";
      const nombreVer = utils.nombreAlVer(pub.tipo, pub.usuario_tipo);
      const urgenteBadge = pub.tipo === "suplencia" && pub.urgente ? `<span class="card-type tipo-urgente">Urgente</span>` : "";

      // Título: la especialidad. Con tres o más no cabe: se dice y se listan todas debajo.
      const especialidades = (pub.especialidades || []).map(e => e.nombre);
      const muchas = especialidades.length > 2;
      const tituloTarjeta = utils.tituloPublicacion(especialidades);
      const autor = pub.usuario_tipo === "clinica" ? nombreClinica : (pub.usuario_nombre || "Dentista");
      const chip = (icono, texto) => `<span class="chip">${ico(icono)}${utils.escapeHtml(texto)}</span>`;
      const chips = [
        muchas && chip("tooth", especialidades.join(", ")),
        pub.tipo === "suplencia" && (pub.fecha_desde || pub.fecha_hasta)
          && chip("calendar-dots", [...new Set([pub.fecha_desde, pub.fecha_hasta].filter(Boolean))].map(f => utils.formatearDia(f)).join(" → ")),
        pub.contrato && chip("clipboard-text", pub.contrato),
        pub.jornada && chip("clock", pub.jornada),
        pub.salario && chip("currency-eur", pub.salario),
        pub.experiencia_minima !== null && pub.experiencia_minima !== undefined && chip("graduation-cap", `${pub.experiencia_minima} años exp.`)
      ].filter(Boolean).join("");

      return `
        <article class="card tarjeta ${tipoClase}" onclick="utils.clicEnTarjeta(event, () => app.publicaciones.verDetalle(${pub.id}))">
          <div class="tarjeta-etiquetas"><span class="card-type ${tipoClase}">${tipoBadge}</span>${urgenteBadge}${ocultoBadge}${caducidadBadge}</div>
          <div class="tarjeta-cabecera">
            ${utils.avatarTarjetaHtml(pub.usuario_foto_id, pub.usuario_tipo)}
            <div>
              <h3><button type="button" class="tarjeta-titulo" onclick="app.publicaciones.verDetalle(${pub.id})">${utils.escapeHtml(tituloTarjeta)}</button></h3>
              <p class="tarjeta-lugar">${utils.escapeHtml(autor)} · ${utils.escapeHtml(ciudadLabel)}</p>
            </div>
          </div>
          ${chips ? `<div class="chips">${chips}</div>` : ""}
          ${utils.barraCompatibilidad(pub)}
          <div class="tarjeta-pie">
            <p class="tarjeta-fecha"><span>${utils.formatearFecha(pub.creado_en)}</span>
              <button type="button" class="tarjeta-ver" onclick="app.publicaciones.verDetalle(${pub.id})">Ver ${nombreVer}</button></p>
            ${esMia
              ? this._accionesPropias(pub, { caducidad, colabDeClinicaCard, generatedTitle, candidatos: candidatosPorOferta[pub.id] || 0 })
              : this._accionesAjenas(pub, { colabDeClinicaCard, postulada: misPostulaciones.find(p => p.publicacion_id === pub.id) })}
          </div>
        </article>
      `;
    },

    // Botones de una publicación de la otra parte: uno principal (postularse o ver cómo
    // va la postulación) y, como iconos, chat y correo
    _accionesAjenas(pub, { colabDeClinicaCard, postulada }) {
      const deClinica = pub.tipo === "oferta" || pub.tipo === "suplencia" || colabDeClinicaCard;
      if (estadoApp.tipoUsuario !== (deClinica ? "dentista" : "clinica")) return "";
      const principal = postulada
        ? `<button class="btn-postulada" onclick="app.stats.mostrarEstadoMiPostulacion(${pub.id})" data-tooltip="Ver el estado de tu postulación">Postulada (${utils.textoEstado(postulada.estado)})</button>
           ${utils.botonIcono("trash", "Retirar tu postulación", `app.candidaturas.retirarPostulacion(${postulada.id})`, "btn-icono-peligro")}`
        : `<button class="btn-primary" onclick="app.publicaciones.postularse(${pub.id})">Postularme</button>`;
      return `<div class="tarjeta-acciones">${principal}${
        app.perfiles.botonesContacto(pub.usuario_id, pub.usuario_nombre || pub.nombre_contacto, deClinica ? "clinica" : "dentista")}</div>`;
    },

    // Botones de una publicación propia: el principal es lo que toca hacer ahora (renovar,
    // ver quién se ha postulado…) y el resto va debajo, más discreto
    _accionesPropias(pub, { caducidad, colabDeClinicaCard, generatedTitle, candidatos }) {
      const arg = utils.argJs(generatedTitle);
      const deClinica = pub.tipo === "oferta" || pub.tipo === "suplencia" || colabDeClinicaCard;
      const quien = deClinica ? "Dentistas postulados" : "Clínicas postuladas";
      const verPostulados = `app.modal.abrirCandidatos(${pub.id}, '${utils.argJs(`${quien} · ${pub.sede_nombre || pub.ciudad || generatedTitle}`)}')`;
      const mini = (icono, texto, accion, ayuda, clase = "") =>
        `<button type="button" class="btn-mini ${clase}" onclick="${accion}" data-tooltip="${ayuda}">${ico(icono)} ${texto}</button>`;
      const botonPostulados = candidatos > 0 ? `<button class="btn-primary" onclick="${verPostulados}" data-tooltip="Ver quién se ha postulado">${ico("users")} ${quien} (${candidatos})</button>` : "";
      if (caducidad === "cubierta") return botonPostulados && `<div class="tarjeta-acciones">${botonPostulados}</div>`;
      const urgente = {
        caducada: `<button class="btn-primary" onclick="app.publicaciones.renovar(${pub.id})" data-tooltip="Vuelve a salir en las búsquedas durante 6 meses más">${ico("arrows-clockwise")} Renovar</button>`,
        pronto: `<button class="btn-primary" onclick="app.publicaciones.renovar(${pub.id})" data-tooltip="6 meses más desde hoy">${ico("arrows-clockwise")} Renovar</button>`,
        "dias-pasados": `<button class="btn-primary" onclick="app.publicaciones.republicarSuplencia(${pub.id})" data-tooltip="Otra suplencia igual, con días nuevos (esta se retira al publicarla)">${ico("calendar-dots")} Publicar con días nuevos</button>`
      }[caducidad];
      const principal = urgente || botonPostulados;
      const caducada = caducidad === "caducada";
      const resto = [
        urgente && candidatos > 0 && mini("users", `${quien} (${candidatos})`, verPostulados, "Ver quién se ha postulado"),
        mini("check-circle", "Cubierta", `app.publicaciones.cubrir(${pub.id})`, "Ya has encontrado a alguien: se cierra y se avisa a quien se postuló"),
        !caducada && pub.tipo === "suplencia" && mini("calendar-dots", "Dentistas disponibles", `app.suplencias.verDisponibles(${pub.id}, '${arg}')`, "Dentistas disponibles para estos días"),
        !caducada && colabDeClinicaCard && mini("calendar-dots", "Dentistas disponibles", `app.colaboraciones.verDisponibles(${pub.id}, '${arg}')`, "Dentistas disponibles para estos días"),
        !caducada && mini("link-simple", "Copiar enlace", `app.publicaciones.copiarEnlacePublico(${pub.id})`, `Copiar el enlace público de esta ${utils.nombrePublicacion(pub.usuario_tipo)}`),
        !caducada && mini("chart-bar", "Estadísticas", `app.stats.mostrarEstadisticasPublicacion(${pub.id}, '${arg}')`, `Ver las estadísticas de esta ${utils.nombrePublicacion(pub.usuario_tipo)}`),
        mini("trash", "Retirar", `app.publicaciones.retirarPublicacion(${pub.id})`, `Retirar esta ${utils.nombrePublicacion(pub.usuario_tipo)}`, "btn-mini-peligro")
      ].filter(Boolean).join("");
      return `${principal ? `<div class="tarjeta-acciones">${principal}</div>` : ""}<div class="tarjeta-secundarias">${resto}</div>`;
    },

    _vista(id) {
      return estadoApp.publicacionesVistas[id] || estadoApp.publicaciones.find(p => p.id === id);
    },

    // "Ver oferta/solicitud" de una tarjeta. Si la tarjeta está en una ventana (mapa,
    // notificaciones), se cierra: el detalle se abriría por debajo.
    verDetalle(id) {
      const pub = this._vista(id);
      if (!pub) return app.rutas.abrirPublicacion(id);
      document.getElementById("modalInteresados")?.classList.remove("active");
      app.modal.abrirDetalleConManejo(pub);
      // Desde "Mi perfil": el detalle va por encima y al cerrarlo se vuelve a él
      if (document.getElementById("modalPerfil").classList.contains("active")) {
        document.getElementById("modalDetalle").classList.add("modal-encima");
      }
    },

    postularse(id) {
      estadoApp.publicacionActual = this._vista(id);
      app.modal.abrirPostularseModal();
    },

    // Tarjetas separadas por apartado (empleo, suplencias, colaboraciones), cada uno con
    // su título. Si todas son del mismo apartado, sin títulos. `dentistas`: los que ve una
    // clínica por lo que marcan en su perfil (días → "Suplencias", semana →
    // "Colaboraciones"), con su tarjeta de perfil, cada uno en su apartado.
    // `totales` (por tipo): lo que hay en toda la búsqueda, para el título de cada apartado
    // cuando la lista va por páginas.
    agruparHtml(lista, tarjetas, { enModal = false, dentistas = [], diasElegidos = [], totales = null } = {}) {
      const clase = `publicaciones${enModal ? " publicaciones-en-modal" : ""}`;
      const orden = ["oferta", "solicitud", "suplencia", "colaboracion"];
      const grupos = [];
      lista.forEach((pub, i) => {
        const autor = pub.usuario_tipo || (pub.tipo === "solicitud" ? "dentista" : "clinica");
        const nombre = app.perfiles.nombreGrupo(pub.tipo, autor);
        let g = grupos.find(x => x.nombre === nombre);
        if (!g) grupos.push(g = { nombre, tipo: pub.tipo, orden: orden.indexOf(pub.tipo), html: [] });
        g.html.push(tarjetas[i]);
      });
      dentistas.forEach(d => {
        const nombre = d.apartado === "suplencia" ? "[[siren]] Suplencias" : "[[handshake]] Colaboraciones";
        let g = grupos.find(x => x.nombre === nombre);
        if (!g) grupos.push(g = { nombre, tipo: d.apartado, orden: orden.indexOf(d.apartado), html: [] });
        g.html.push(app.perfiles.tarjetaHtml(d, { diasElegidos: d.apartado === "suplencia" ? diasElegidos : [] }));
      });
      if (!grupos.length) return "";
      if (grupos.length === 1) return `<div class="${clase}">${grupos[0].html.join("")}</div>`;
      return grupos.sort((a, b) => a.orden - b.orden)
        .map(g => `<h3 class="titulo-grupo-publicaciones">${utils.conIconos(g.nombre)} (${totales?.[g.tipo] ?? g.html.length})</h3><div class="${clase}">${g.html.join("")}</div>`)
        .join("");
    },

    // Varias ofertas o solicitudes en una ventana, con la misma tarjeta que el listado
    async mostrarEnModal(lista, titulo) {
      const contexto = await this.contextoTarjetas();
      document.getElementById("interesadosBody").innerHTML =
        this.agruparHtml(lista, lista.map(p => this.tarjetaHtml(p, contexto)), { enModal: true });
      const modal = document.getElementById("modalInteresados");
      modal.querySelector(".modal-header h2").textContent = titulo;
      modal.classList.add("active");
    },

    // Un apartado (empleo, suplencias o colaboraciones) de lo que tiene activo una
    // clínica o un dentista (tarjeta de perfil, mapa, ficha). `ids`: todas las suyas;
    // se enseñan las de ese tipo.
    async verDeUsuario(ids, nombre, autorTipo, tipo) {
      try {
        const todas = ids.length ? await utils.request(`/publicaciones?ids=${ids.slice(0, 100).join(",")}&limit=100`) : [];
        const lista = (todas || []).filter(p => p.tipo === tipo);
        const grupo = app.perfiles.nombreGrupo(tipo, autorTipo);
        const nombreGrupo = grupo.slice(grupo.indexOf(" ") + 1); // sin el icono
        if (!lista.length) {
          utils.mostrarAlerta(`Ya no tiene ${nombreGrupo.toLowerCase()} activas`, "info");
          return;
        }
        // Desde una ficha: la lista ocupa su lugar
        document.getElementById("modalDetalle")?.classList.remove("active", "modal-encima");
        await this.mostrarEnModal(lista, `${nombreGrupo} de ${nombre} (${lista.length})`);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async cargar(pagina = 1) {
      // Cerrar todos los modales antes de cargar
      app.modal.cerrarTodosModales();

      // Determinar tipo según modo. `autor` acota quién lo publica: una colaboración la
      // puede publicar una clínica o un dentista, así que el tipo no basta.
      let tipo;
      let autor = null;
      if (estadoApp.filtros.verSuplencias) {
        // Suplencias y turnos sueltos (solo dentistas navegando)
        tipo = 'suplencia';
        autor = 'clinica';
      } else if (estadoApp.filtros.verColaboraciones) {
        // Colaboraciones: las ven los dos roles, y cada uno ve las que publica el otro
        tipo = 'colaboracion';
        autor = estadoApp.tipoUsuario === 'clinica' ? 'dentista' : 'clinica';
      } else if (estadoApp.filtros.soloMias) {
        // Mis publicaciones: salen todas las propias (oferta, suplencia y colaboración
        // en la clínica; solicitud en el dentista), salvo que la clínica haya elegido
        // filtrar por un tipo concreto con el selector de esa vista.
        tipo = estadoApp.tipoUsuario === 'clinica'
          ? (document.getElementById("filterTipoMisPublicaciones")?.value || null)
          : null;
      } else if (estadoApp.tipoUsuario === 'clinica') {
        // Ver todas: las clínicas ven lo que publican los dentistas: SOLICITUDES de
        // empleo y COLABORACIONES
        tipo = document.getElementById("filterTipoPublicacionesClinica")?.value || 'solicitud,colaboracion';
        autor = 'dentista';
      } else {
        // Candidatos ven, juntas, las OFERTAS + SUPLENCIAS + COLABORACIONES de las
        // clínicas ("Publicaciones de clínicas"), salvo que acoten con el selector de
        // tipo de esta vista.
        const tipoElegido = document.getElementById("filterTipoPublicacionesClinica")?.value;
        tipo = tipoElegido || 'oferta,suplencia,colaboracion';
        autor = 'clinica';
      }

      // Los filtros propios de la vista de suplencias se muestran u ocultan según el
      // modo. Se hace en un helper porque hay que repetirlo al cambiar a vistas que no
      // pasan por aquí (Mis Publicaciones, Mis Postulaciones…), donde antes se quedaba
      // el menú de suplencias colgado.
      app.filtros.sincronizarUISuplencias();

      // Orden por compatibilidad: solo para dentistas (usa su perfil). Si una clínica
      // lo tuviera seleccionado por lo que sea, se vuelve al orden por defecto.
      const optCompat = document.getElementById("ordenCompatibilidad");
      if (optCompat) {
        const mostrarCompat = estadoApp.tipoUsuario === 'dentista';
        optCompat.hidden = !mostrarCompat;
        optCompat.style.display = mostrarCompat ? "" : "none";
        const sel = document.getElementById("filterOrden");
        if (!mostrarCompat && sel.value === 'compatibilidad') sel.value = 'recientes';
      }

      const q = document.getElementById("filterQ").value;
      const ciudad = app.filtros.ciudadSeleccionada();
      const radioKm = document.getElementById("filterRadio")?.value || "";
      const especialidad = document.getElementById("filterEspecialidad").value;
      const contrato = document.getElementById("filterContrato").value;
      const jornada = document.getElementById("filterJornada").value;
      const equipamiento = document.getElementById("filterEquipamiento").value;
      const certificacion = document.getElementById("filterCertificacion").value;
      const retribucion = document.getElementById("filterRetribucion").value;
      const salarioMin = document.getElementById("filterSalarioMin").value;
      const experienciaMin = document.getElementById("filterExperienciaMin").value;
      const dias = app.filtros.diasElegidos();
      const diaSemana = document.getElementById("filterDiaSemana")?.value || "";
      const turno = document.getElementById("filterTurno")?.value || "";
      const orden = document.getElementById("filterOrden").value;

      estadoApp.filtros = { tipo, q, ciudad, radioKm, especialidad, contrato, jornada, equipamiento, certificacion, retribucion, salarioMin, experienciaMin, orden,
        soloMias: estadoApp.filtros.soloMias, verSuplencias: estadoApp.filtros.verSuplencias, verColaboraciones: estadoApp.filtros.verColaboraciones };

      let url = "/publicaciones?";
      if (tipo) url += `tipo=${tipo}&`;
      if (autor) url += `autor=${autor}&`;
      if (estadoApp.filtros.soloMias && estadoApp.usuario) {
        url += `usuario_id=${estadoApp.usuario.id}&`;
        // "Mis Publicaciones": primero las ofertas de empleo y luego las suplencias.
        // Aquí no hay filtros que aplicar: son las propias y salen todas.
        url += `sort=tipo&`;
      } else {
        if (q) url += `q=${encodeURIComponent(q)}&`;
        if (ciudad) url += `ciudad=${encodeURIComponent(ciudad)}&`;
        if (ciudad && radioKm) url += `radioKm=${encodeURIComponent(radioKm)}&`;
        if (especialidad) url += `especialidad=${especialidad}&`;
        if (contrato) url += `contrato=${encodeURIComponent(contrato)}&`;
        if (jornada) url += `jornada=${encodeURIComponent(jornada)}&`;
        if (equipamiento) url += `equipamiento=${encodeURIComponent(equipamiento)}&`;
        if (certificacion) url += `certificacion=${encodeURIComponent(certificacion)}&`;
        if (retribucion) url += `retribucion=${retribucion}&`;
        if (salarioMin) url += `salarioMin=${salarioMin}&`;
        if (experienciaMin) url += `experienciaMin=${experienciaMin}&`;
        // Días: solo en suplencias (usa suplencia_dias); día de la semana y turno, solo
        // en colaboraciones (colaboracion_dias)
        if (estadoApp.filtros.verSuplencias && dias.length) url += `fechas=${dias.join(",")}&`;
        if (estadoApp.filtros.verColaboraciones && diaSemana) url += `diaSemana=${diaSemana}&`;
        if (estadoApp.filtros.verColaboraciones && turno) url += `turno=${turno}&`;
        const incorporacion = app.filtros.fechaIncorporacion();
        if (incorporacion) url += `incorporacion=${incorporacion}&`;
        // "Encajan con mi disponibilidad": cruza suplencia_dias (o colaboracion_dias)
        // con mi disponibilidad, por fecha o semanal según la vista
        if ((estadoApp.filtros.verSuplencias || estadoApp.filtros.verColaboraciones) && estadoApp.tipoUsuario === 'dentista' &&
            document.getElementById("filterMiDisponibilidad")?.checked && estadoApp.usuario) {
          url += `disponibleUsuarioId=${estadoApp.usuario.id}&`;
        }
        if (orden && orden !== 'recientes') {
          url += `sort=${orden}&`;
          if (orden === 'relevancia' && estadoApp.usuario) url += `paraUsuarioId=${estadoApp.usuario.id}&`;
        } else if (estadoApp.filtros.verSuplencias) {
          // Suplencias: urgentes primero y luego por fecha de inicio más próxima
          url += `sort=fecha&`;
        } else if (estadoApp.tipoUsuario === 'clinica' && autor === 'dentista') {
          // Clínicas viendo dentistas: por defecto, agrupados por ciudad y, dentro de
          // cada una, por especialidad.
          url += `sort=ciudad&`;
        } else if (estadoApp.tipoUsuario === 'dentista' && estadoApp.vistaActual === 'publicaciones') {
          // Dentistas viendo "Publicaciones de clínicas" (oferta+suplencia+colaboración
          // juntas, o una sola si acotan el tipo): primero ofertas, luego suplencias y
          // luego colaboraciones; dentro de cada tipo, las más recientes primero.
          url += `sort=tipo&`;
        }
      }

      // En el mapa salen todos los resultados de una vez (no hay "Cargar más")
      if (estadoApp.enMapa) pagina = 1;
      const limit = estadoApp.enMapa ? 500 : 20;
      // Cuántas son en total (por tipo y de quién), con los mismos filtros: la lista va
      // por páginas y el mapa por puntos, y los dos tienen que decir lo mismo
      const urlResumen = url.replace("/publicaciones?", "/publicaciones/resumen?");
      url += `page=${pagina}&limit=${limit}`;

      // Lo que cada dentista marca en Mi perfil también sale en la búsqueda de una
      // clínica: sus días (apartado "Suplencias": los dentistas no publican suplencias) y
      // su semana (apartado "Colaboraciones", junto a las que publica). Y en "Todos los
      // tipos", con el resto.
      const esClinica = estadoApp.tipoUsuario === 'clinica';
      const todos = esClinica && estadoApp.vistaActual === 'publicaciones' && !estadoApp.filtros.soloMias
        && !document.getElementById("filterTipoPublicacionesClinica")?.value;
      const soloDentistas = esClinica && estadoApp.filtros.verSuplencias;
      const apartados = !esClinica ? []
        : [...(soloDentistas || todos ? ["suplencia"] : []), ...(estadoApp.filtros.verColaboraciones || todos ? ["colaboracion"] : [])];

      const peticion = ++this._peticion;
      if (pagina === 1 && !estadoApp.enMapa) {
        this.mostrarSiluetas([estadoApp.filtros.soloMias, estadoApp.filtros.verSuplencias, estadoApp.filtros.verColaboraciones].map(Number).join(""));
      }
      try {
        const sinResumen = estadoApp.filtros.soloMias || soloDentistas;
        const [publicaciones, resumen, ...dentistas] = await Promise.all([
          soloDentistas ? [] : utils.request(url),
          pagina > 1 ? estadoApp.resumenBusqueda : (sinResumen ? null : utils.request(urlResumen)),
          ...(pagina === 1
            ? apartados.map(apartado => this.dentistasDisponibles(apartado, { dias, diaSemana, turno }))
            : [estadoApp.dentistasDisponibles])
        ]);
        if (peticion !== this._peticion) return; // llegó una búsqueda más reciente
        const recibidas = publicaciones.length; // para saber si hay otra página
        // "Mis ofertas": al final, las propias que han caducado (para renovarlas)
        if (estadoApp.filtros.soloMias && pagina === 1) {
          const caducadas = await utils.request("/publicaciones/caducadas").catch(() => []);
          if (peticion !== this._peticion) return;
          app.apartados.actualizarPropias(caducadas);
          publicaciones.push(...caducadas.filter(p => !tipo || String(tipo).split(",").includes(p.tipo)));
        }
        estadoApp.publicaciones = pagina === 1 ? publicaciones : estadoApp.publicaciones.concat(publicaciones);
        estadoApp.dentistasDisponibles = dentistas.flat();
        estadoApp.resumenBusqueda = resumen;
        estadoApp.paginaActual = pagina;
        estadoApp.hayMasPublicaciones = !estadoApp.enMapa && recibidas === limit;
        app.ui.renderizarPublicaciones();
        if (!estadoApp.filtros.soloMias) app.apartados.actualizar(this.resumenBusqueda(estadoApp.dentistasDisponibles).porTipo);
      } catch (error) {
        this.quitarSiluetas("app.publicaciones.cargar()");
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Al entrar en una vista, siluetas en el sitio de las tarjetas. Al cambiar un filtro
    // no: se queda lo que había hasta que llega lo nuevo, que salta menos.
    mostrarSiluetas(vista) {
      const container = document.getElementById("publicacionesContainer");
      if (this._vistaPintada === vista && container.innerHTML) return;
      this._vistaPintada = vista;
      container.innerHTML = utils.siluetas({ tarjetas: 6 });
    },

    // Si la carga falla, que no se queden ahí para siempre
    quitarSiluetas(reintentar) {
      const container = document.getElementById("publicacionesContainer");
      if (!container.querySelector(".siluetas")) return;
      this._vistaPintada = null;
      container.innerHTML = utils.vacioHtml("arrows-clockwise", "No se ha podido cargar", "Comprueba tu conexión y vuelve a probar.",
        `<button type="button" class="btn-primary" onclick="${reintentar}">Reintentar</button>`);
    },

    _peticion: 0,

    // Dentistas con días marcados para suplencias (apartado "suplencia"; con `dias`,
    // libres alguno) o con semana para colaboraciones ("colaboracion"; con `diaSemana` y
    // `turno`), con los mismos filtros de dónde y especialidad que la búsqueda. Cada uno
    // lleva `apartado`. En suplencias, primero los que tienen libres más de esos días.
    async dentistasDisponibles(apartado, { dias = [], diaSemana = "", turno = "" } = {}) {
      const params = new URLSearchParams({ rol: "dentista", [apartado === "suplencia" ? "suplencias" : "colaboraciones"]: "1" });
      const ciudad = app.filtros.ciudadSeleccionada();
      const radioKm = document.getElementById("filterRadio")?.value || "";
      const especialidad = document.getElementById("filterEspecialidad").value;
      if (ciudad) params.set("ciudad", ciudad);
      if (ciudad && radioKm) params.set("radioKm", radioKm);
      if (especialidad) params.set("especialidad", especialidad);
      if (apartado === "suplencia" && dias.length) params.set("fechas", dias.join(","));
      if (apartado === "colaboracion" && diaSemana) params.set("diaSemana", diaSemana);
      if (apartado === "colaboracion" && turno) params.set("turno", turno);
      const data = await utils.request(`/perfiles?${params}`);
      const libres = (d) => d.disponibilidad?.suplencias?.coinciden?.length || 0;
      return (data.perfiles || []).map(d => ({ ...d, apartado })).sort((a, b) => libres(b) - libres(a));
    },

    // Cuántas salen por apartado y de cuántas clínicas o dentistas, contando también a
    // los dentistas que salen por su perfil: "Ofertas de empleo: 33 · Colaboraciones:
    // 1 — de 10 clínicas". El mapa enseña la frase entera; la lista, solo de quién son
    // (`de`), porque cuántas hay en cada apartado ya lo dicen las pestañas.
    resumenBusqueda(dentistas = []) {
      const r = estadoApp.resumenBusqueda || { por_tipo: {}, autores: [] };
      const porTipo = { ...r.por_tipo };
      dentistas.forEach(d => { porTipo[d.apartado] = (porTipo[d.apartado] || 0) + 1; });
      const autores = new Set([...(r.autores || []), ...dentistas.map(d => d.id)].map(Number));
      const esClinica = estadoApp.tipoUsuario === "clinica";
      const grupos = esClinica
        ? [["solicitud", "[[briefcase]] Solicitudes de empleo"], ["suplencia", "[[siren]] Suplencias"], ["colaboracion", "[[handshake]] Colaboraciones"]]
        : app.perfiles.gruposPublicacion("clinica");
      const partes = grupos.filter(([tipo]) => porTipo[tipo]).map(([tipo, nombre]) => `${nombre}: ${porTipo[tipo]}`);
      const quien = esClinica ? (autores.size === 1 ? "dentista" : "dentistas") : (autores.size === 1 ? "clínica" : "clínicas");
      // Dentistas con el perfil oculto: salen solo por sus solicitudes (no en "Dentistas"),
      // así que se dice cuántos son para que el número no parezca un error
      const ocultos = esClinica ? (r.autores_ocultos || 0) : 0;
      const nota = ocultos ? ` (${ocultos} con el perfil oculto: ${ocultos === 1 ? "sale" : "salen"} solo por sus solicitudes)` : "";
      return {
        porTipo,
        de: partes.length ? `Resultados de ${autores.size} ${quien}${nota}` : "",
        texto: partes.length ? `${partes.join(" · ")} — de ${autores.size} ${quien}${nota}` : ""
      };
    },

    async crear(tipo) {
      if (!estadoApp.token) {
        utils.mostrarAlerta("Debes iniciar sesión para publicar", "error");
        return;
      }

      let formData;
      if (tipo === "oferta") {
        // Obtener especialidades seleccionadas
        const especialidadesCheckboxes = document.querySelectorAll('#ofertaEspecialidadesContainer input[type="checkbox"]:checked');
        const especialidades = Array.from(especialidadesCheckboxes).map(cb => parseInt(cb.value));
        const ciudad = document.getElementById("ofertaCiudad").value;
        const especialidadNombre = especialidades.length > 0 ? estadoApp.especialidades.find(e => e.id === especialidades[0])?.nombre : "Dentista";

        formData = {
          tipo: "oferta",
          descripcion: document.getElementById("ofertaDescripcion").value,
          ciudad: ciudad,
          especialidades: especialidades,
          contrato: document.getElementById("ofertaContrato").value || null,
          jornada: document.getElementById("ofertaJornada").value || null,
          salario: (() => {
            const desde = document.getElementById("ofertaSalarioDesde").value;
            const hasta = document.getElementById("ofertaSalarioHasta").value;
            if (!desde && !hasta) return null;
            return !hasta ? `Desde ${desde} €/mes` : !desde ? `Hasta ${hasta} €/mes` : `${desde}-${hasta} €/mes`;
          })(),
          salarioDesde: document.getElementById("ofertaSalarioDesde").value || null,
          salarioHasta: document.getElementById("ofertaSalarioHasta").value || null,
          experiencia: document.getElementById("ofertaExperiencia").value || null,
          nombre_contacto: document.getElementById("ofertaNombreContacto").value,
          email_contacto: document.getElementById("ofertaEmailContacto").value,
          telefono_contacto: document.getElementById("ofertaTelefonoContacto").value || null,
          // "principal" (ciudad del perfil) no lleva sede; un centro sí
          sede_id: (() => { const v = document.getElementById("ofertaSede")?.value; return v && v !== "principal" ? v : null; })(),
          retribucionTipo: document.querySelector('input[name="ofertaRetribucionTipo"]:checked')?.value || 'fijo',
          retribucionPorcentaje: document.getElementById("ofertaRetribucionPorcentaje").value || null,
          equipamiento: Array.from(document.querySelectorAll('#ofertaEquipamientoContainer input[type="checkbox"]:checked')).map(cb => cb.value),
          preguntas: Array.from(document.querySelectorAll('.ofertaPregunta')).map(i => i.value.trim()).filter(v => v)
        };
      } else if (tipo === "suplencia") {
        const especialidadesCheckboxes = document.querySelectorAll('#suplenciaEspecialidadesContainer input[type="checkbox"]:checked');
        const especialidades = Array.from(especialidadesCheckboxes).map(cb => parseInt(cb.value));

        formData = {
          tipo: "suplencia",
          descripcion: document.getElementById("suplenciaDescripcion").value,
          ciudad: document.getElementById("suplenciaCiudad").value,
          especialidades: especialidades,
          salario: document.getElementById("suplenciaSalario").value || null,
          dias: app.calendario.obtener("suplenciaCalendario"),
          urgente: document.getElementById("suplenciaUrgente").checked,
          nombre_contacto: document.getElementById("suplenciaNombreContacto").value,
          email_contacto: document.getElementById("suplenciaEmailContacto").value,
          telefono_contacto: document.getElementById("suplenciaTelefonoContacto").value || null,
          // "principal" (ciudad del perfil) no lleva sede; un centro sí
          sede_id: (() => { const v = document.getElementById("suplenciaSede")?.value; return v && v !== "principal" ? v : null; })(),
          retribucionTipo: document.querySelector('input[name="suplenciaRetribucionTipo"]:checked')?.value || 'fijo',
          retribucionPorcentaje: document.getElementById("suplenciaRetribucionPorcentaje").value || null,
          equipamiento: Array.from(document.querySelectorAll('#suplenciaEquipamientoContainer input[type="checkbox"]:checked')).map(cb => cb.value),
          preguntas: Array.from(document.querySelectorAll('.suplenciaPregunta')).map(i => i.value.trim()).filter(v => v)
        };
      } else if (tipo === "colaboracion") {
        // La publica una clínica (como suplencia: sede, equipamiento, preguntas de
        // criba) o un dentista (como solicitud: contacto editable, sin sede).
        const esClinicaColab = estadoApp.tipoUsuario === 'clinica';
        const especialidadesCheckboxes = document.querySelectorAll('#colaboracionEspecialidadesContainer input[type="checkbox"]:checked');
        const especialidades = Array.from(especialidadesCheckboxes).map(cb => parseInt(cb.value));

        formData = {
          tipo: "colaboracion",
          descripcion: document.getElementById("colaboracionDescripcion").value,
          ciudad: document.getElementById("colaboracionCiudad").value,
          especialidades: especialidades,
          salario: document.getElementById("colaboracionSalario").value || null,
          diasSemana: app.diasSemana.obtener("colaboracionDiasSemana"),
          retribucionTipo: document.querySelector('input[name="colaboracionRetribucionTipo"]:checked')?.value || 'fijo',
          retribucionPorcentaje: document.getElementById("colaboracionRetribucionPorcentaje").value || null,
          nombre_contacto: esClinicaColab
            ? document.getElementById("colaboracionNombreContacto").value
            : document.getElementById("colaboracionNombreContactoDentista").value,
          email_contacto: esClinicaColab
            ? document.getElementById("colaboracionEmailContacto").value
            : document.getElementById("colaboracionEmailContactoDentista").value,
          telefono_contacto: (esClinicaColab
            ? document.getElementById("colaboracionTelefonoContacto").value
            : document.getElementById("colaboracionTelefonoContactoDentista").value) || null,
          equipamiento: esClinicaColab
            ? Array.from(document.querySelectorAll('#colaboracionEquipamientoContainer input[type="checkbox"]:checked')).map(cb => cb.value)
            : [],
          preguntas: esClinicaColab
            ? Array.from(document.querySelectorAll('.colaboracionPregunta')).map(i => i.value.trim()).filter(v => v)
            : []
        };
        if (esClinicaColab) {
          // "principal" (ciudad del perfil) no lleva sede; un centro sí
          formData.sede_id = (() => { const v = document.getElementById("colaboracionSede")?.value; return v && v !== "principal" ? v : null; })();
        }
      } else {
        // Obtener especialidades seleccionadas
        const especialidadesCheckboxes = document.querySelectorAll('#solicitudEspecialidadesContainer input[type="checkbox"]:checked');
        const especialidades = Array.from(especialidadesCheckboxes).map(cb => parseInt(cb.value));
        // Sin especialidad, el matching no la cruza con las ofertas que piden una
        if (!especialidades.length) {
          utils.mostrarAlerta("Elige al menos una especialidad: sin ella, las clínicas que la buscan no te encuentran", "error");
          return;
        }
        const municipio = app.ciudades.resolver(document.getElementById("solicitudCiudad").value, document.getElementById("solicitudProvincia").value);
        if (!municipio) {
          utils.mostrarAlerta(app.ciudades.NO_ESTA, "error");
          return;
        }

        formData = {
          tipo: "solicitud",
          descripcion: document.getElementById("solicitudDescripcion").value,
          ciudad: municipio.m,
          provincia: municipio.p,
          especialidades: especialidades,
          contrato: document.getElementById("solicitudContrato").value || null,
          jornada: document.getElementById("solicitudJornada").value || null,
          experiencia: document.getElementById("solicitudExperiencia").value || null,
          nombre_contacto: document.getElementById("solicitudNombreContacto").value,
          email_contacto: document.getElementById("solicitudEmailContacto").value,
          telefono_contacto: document.getElementById("solicitudTelefonoContacto").value || null
        };
      }

      if (formData.salarioDesde && formData.salarioHasta && Number(formData.salarioHasta) < Number(formData.salarioDesde)) {
        utils.mostrarAlerta("El salario «hasta» no puede ser menor que el «desde»", "error");
        return;
      }

      // Colaboración de clínica se comporta como oferta/suplencia (necesita sede); de
      // dentista, como solicitud (contacto obligatorio, validado más abajo).
      const colabDeClinica = tipo === 'colaboracion' && estadoApp.tipoUsuario === 'clinica';
      const colabDeDentista = tipo === 'colaboracion' && estadoApp.tipoUsuario === 'dentista';
      const esClinicaPub = (tipo === 'oferta' || tipo === 'suplencia' || colabDeClinica);
      if (esClinicaPub && !document.getElementById(`${tipo}Sede`)?.value) {
        utils.mostrarAlerta("Elige una ubicación para publicar", "error");
        return;
      }

      // Para ofertas/suplencias/colaboraciones de clínica, ciudad, empresa y contacto
      // se derivan de la sede/perfil en el backend; solicitud y colaboración de
      // dentista exigen nombre y email en el propio formulario.
      const exigeContacto = tipo === 'solicitud' || colabDeDentista;
      if (exigeContacto && (!formData.nombre_contacto || !formData.email_contacto)) {
        utils.mostrarAlerta("Por favor completa todos los campos obligatorios", "error");
        return;
      }

      if (tipo === "suplencia" && (!formData.dias || formData.dias.length === 0)) {
        utils.mostrarAlerta("Marca en el calendario al menos un día para la suplencia", "error");
        return;
      }

      if (tipo === "colaboracion" && (!formData.diasSemana || formData.diasSemana.length === 0)) {
        utils.mostrarAlerta("Marca al menos un día de la semana para la colaboración", "error");
        return;
      }

      // Validar el email que introduce el dentista en una solicitud, o quien no tenga
      // contacto de perfil/sede en una colaboración (en oferta/suplencia sale del perfil)
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (exigeContacto && !emailRegex.test(formData.email_contacto)) {
        utils.mostrarAlerta("Por favor ingresa un email válido", "error");
        return;
      }

      try {
        const respuesta = await utils.request("/publicaciones", {
          method: "POST",
          body: JSON.stringify(formData)
        });

        utils.mostrarAlerta(`¡${utils.capitalizar(utils.nombrePropias())} publicada!`, "success");
        app.modal.cerrarPublicar();
        // "Publicar con días nuevos": la suplencia de días pasados se retira (sin preguntar:
        // es lo que dice el botón)
        const reemplazada = tipo === "suplencia" ? estadoApp.reemplazaSuplencia : null;
        estadoApp.reemplazaSuplencia = null;
        if (reemplazada) await utils.request(`/publicaciones/${reemplazada}`, { method: "DELETE" }).catch(() => {});
        app.publicaciones.cargar();
        // Al publicar, la ciudad o la especialidad que faltaban se toman de lo publicado
        app.ciudad.refrescarAviso();
        app.ui.actualizarStats();
        app.onboarding.refrescar();

        document.getElementById(`tab-${tipo}`).querySelector("form").reset();
        if (tipo === "oferta" || tipo === "suplencia" || tipo === "colaboracion") app.publicaciones.toggleRetribucion(tipo);
        if (tipo === "colaboracion") app.diasSemana.crear("colaboracionDiasSemana", {});
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // La solicitud empieza con lo que ya dice el perfil del dentista (ciudad, especialidades,
    // experiencia y contacto) y todo se puede cambiar: puede que busque trabajo fuera de su
    // ciudad. El autocompletado de municipios se monta una sola vez (ver dataset guard en
    // app.ciudades.montar).
    async rellenarSolicitudDesdePerfil() {
      const inputCiudad = document.getElementById("solicitudCiudad");
      const inputProvincia = document.getElementById("solicitudProvincia");
      const labelProvincia = document.getElementById("solicitudProvinciaLabel");
      if (!inputCiudad) return;
      try {
        const u = await utils.request("/auth/mi-perfil");
        const ciudad = u.ciudad || "";
        const provincia = u.provincia || "";
        inputCiudad.value = ciudad;
        if (inputProvincia) inputProvincia.value = provincia;
        if (labelProvincia) labelProvincia.textContent = provincia ? `· Provincia: ${provincia}` : "";
        app.ciudades.montar(inputCiudad, inputProvincia, labelProvincia);

        const poner = (id, valor) => { const el = document.getElementById(id); if (!el.value && valor != null) el.value = valor; };
        poner("solicitudExperiencia", u.anyos_experiencia);
        poner("solicitudDescripcion", u.descripcion);
        poner("solicitudNombreContacto", u.nombre);
        poner("solicitudEmailContacto", u.email);
        poner("solicitudTelefonoContacto", u.movil || u.telefono);
        const { especialidades } = await utils.request("/auth/mi-especialidades");
        const mias = new Set((especialidades || []).map(e => String(e.id ?? e)));
        document.querySelectorAll('#solicitudEspecialidadesContainer input[type="checkbox"]').forEach(cb => { if (mias.has(cb.value)) cb.checked = true; });
      } catch (error) {
        console.error("Error al cargar los datos del perfil:", error);
      }
    },

    // Muestra el campo de importe fijo o el de porcentaje según la opción elegida
    toggleRetribucion(prefijo) {
      const tipo = document.querySelector(`input[name="${prefijo}RetribucionTipo"]:checked`)?.value || 'fijo';
      const grupoFijo = document.getElementById(`${prefijo}SalarioFijoGroup`);
      const grupoPorcentaje = document.getElementById(`${prefijo}RetribucionPorcentajeGroup`);
      grupoFijo.style.display = tipo === 'fijo' ? (prefijo === 'oferta' ? 'flex' : 'block') : 'none';
      grupoPorcentaje.style.display = tipo === 'porcentaje' ? 'block' : 'none';
    },

    async cargarEspecialidadesPublicar(tipo) {
      try {
        if (!estadoApp.especialidades || estadoApp.especialidades.length === 0) {
          await app.especialidades.cargar();
        }

        const containerId = `${tipo}EspecialidadesContainer`;
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = estadoApp.especialidades.map(esp => `
          <label>
            <input type="checkbox" value="${esp.id}">
            ${esp.nombre}
          </label>
        `).join('');
      } catch (error) {
        console.error("Error al cargar especialidades:", error);
      }
    },

    marcarTodasEspecialidades(tipo) {
      const containerId = `${tipo}EspecialidadesContainer`;
      const checkboxes = document.querySelectorAll(`#${containerId} input[type="checkbox"]`);
      const marcarTodas = document.getElementById(`${tipo}MarcarTodas`);

      checkboxes.forEach(cb => {
        cb.checked = marcarTodas.checked;
      });
    },

    // Añade todos los días de un rango al calendario indicado, para no tener que
    // marcarlos uno a uno cuando son seguidos. La usan el alta y la edición de suplencia.
    anadirRangoCalendario(calId, desdeId, hastaId) {
      const desde = document.getElementById(desdeId).value;
      const hasta = document.getElementById(hastaId).value;
      if (!desde) {
        utils.mostrarAlerta("Elige al menos la fecha 'desde' del rango", "error");
        return;
      }
      const actuales = new Set(app.calendario.obtener(calId));
      utils.expandirRango(desde, hasta || desde).forEach(d => actuales.add(d));
      app.calendario.fijar(calId, [...actuales]);
      document.getElementById(desdeId).value = "";
      document.getElementById(hastaId).value = "";
    },

    // Copia al portapapeles la URL pública (indexable) de una oferta
    async copiarEnlacePublico(publicacionId) {
      // Enlace a la propia app: al abrirlo, se procesa el hash y se muestra la ficha de
      // la publicación en solo lectura (ver app.auth.procesarEnlacesDeCorreo). Se parte
      // de la URL actual (sin hash ni parámetros) para conservar dominio y ruta de la app.
      const url = `${window.location.origin + window.location.pathname}#publicacion=${publicacionId}`;
      try {
        await navigator.clipboard.writeText(url);
        utils.mostrarAlerta("Enlace copiado: compártelo donde quieras", "success");
      } catch (e) {
        utils.mostrarAlerta(`Copia este enlace: ${url}`, "info");
      }
    },

    // Marcar como cubierta: se pregunta quién la ha cubierto entre quienes se postularon
    // (opcional). Se cierra y las postulaciones abiertas reciben un aviso educado.
    async cubrir(publicacionId) {
      let postulados = [];
      try {
        const data = await utils.request(`/publicaciones/${publicacionId}/candidatos`);
        postulados = (data.candidatos || []).filter(c => ["pendiente", "vista", "en_proceso", "entrevista", "aceptada"].includes(c.estado));
      } catch (e) { /* sin lista: se puede marcar igualmente */ }
      const quien = estadoApp.tipoUsuario === "clinica" ? "dentistas" : "clínicas";
      const opciones = postulados.map(c => `
        <label class="cubrir-opcion">
          <input type="radio" name="cubrirQuien" value="${c.id}" ${c.estado === "aceptada" ? "checked" : ""}>
          <span><strong>${utils.escapeHtml(c.nombre || "")}</strong> <small>· ${utils.textoEstado(c.estado)}</small></span>
        </label>`).join("");
      document.getElementById("interesadosBody").innerHTML = `
        <div class="cubrir">
          <p>Dejará de salir en las búsquedas.${postulados.length ? ` ${postulados.length === 1 ? `A quien se postuló le avisamos` : `A los ${postulados.length} ${quien} que se postularon les avisamos`} con un mensaje amable de que la plaza está cubierta.` : ""}</p>
          ${postulados.length ? `
            <p><strong>¿Quién la ha cubierto?</strong> <small>(opcional: a esa persona se le avisa de que la has elegido)</small></p>
            ${opciones}
            <label class="cubrir-opcion">
              <input type="radio" name="cubrirQuien" value="" ${postulados.some(c => c.estado === "aceptada") ? "" : "checked"}>
              <span>Nadie de aquí, o prefiero no decirlo</span>
            </label>` : ""}
          <div class="cubrir-botones">
            <button type="button" class="btn-primary" onclick="app.publicaciones.confirmarCubrir(${publicacionId})">${ico('check-circle')} Marcar como cubierta</button>
            <button type="button" class="btn-outline" onclick="document.getElementById('modalInteresados').classList.remove('active')">Cancelar</button>
          </div>
        </div>`;
      const modal = document.getElementById("modalInteresados");
      modal.querySelector(".modal-header h2").textContent = `${utils.capitalizar(utils.nombrePropias())} cubierta`;
      modal.classList.add("active");
    },

    async confirmarCubrir(publicacionId) {
      const elegida = document.querySelector('input[name="cubrirQuien"]:checked')?.value || null;
      try {
        const r = await utils.request(`/publicaciones/${publicacionId}/cubrir`, {
          method: "POST", body: JSON.stringify({ candidatura_id: elegida ? Number(elegida) : null })
        });
        document.getElementById("modalInteresados").classList.remove("active");
        utils.mostrarAlerta(`Marcada como cubierta${r.cerradas ? `. Avisamos ${r.cerradas === 1 ? `a la ${r.aceptada ? "otra " : ""}persona que se postuló` : `a las ${r.aceptada ? "otras " : ""}${r.cerradas} personas que se postularon`}` : ""}`, "success");
        await app.publicaciones.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Otros 6 meses: una caducada vuelve a salir en las búsquedas
    async renovar(publicacionId) {
      try {
        const r = await utils.request(`/publicaciones/${publicacionId}/renovar`, { method: "POST" });
        utils.mostrarAlerta(`Renovada${r.hasta ? ` hasta el ${utils.formatearDia(r.hasta)}` : ""}`, "success");
        await app.publicaciones.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Suplencia con todos sus días pasados: el formulario de suplencia con lo mismo
    // rellenado y el calendario vacío; al publicarla, la vieja se retira
    republicarSuplencia(publicacionId) {
      const pub = (estadoApp.publicaciones || []).find(p => p.id === publicacionId);
      if (!pub) return;
      app.modal.abrirPublicar();
      app.modal.switchTab("suplencia");
      estadoApp.reemplazaSuplencia = publicacionId;
      // Las especialidades y los centros se cargan al abrir: se rellena cuando ya están
      setTimeout(() => {
        const poner = (id, v) => { const el = document.getElementById(id); if (el && v != null) el.value = v; };
        poner("suplenciaDescripcion", pub.descripcion);
        poner("suplenciaSalario", pub.salario);
        const urgente = document.getElementById("suplenciaUrgente");
        if (urgente) urgente.checked = !!pub.urgente;
        const ids = new Set((pub.especialidades || []).map(e => String(e.id)));
        document.querySelectorAll('#suplenciaEspecialidadesContainer input[type="checkbox"]').forEach(cb => { cb.checked = ids.has(cb.value); });
        // La misma ubicación: su centro o, sin centro, la ciudad principal de la clínica
        const sede = document.getElementById("suplenciaSede");
        const ubicacion = pub.sede_id ? String(pub.sede_id) : "principal";
        if (sede && [...sede.options].some(o => o.value === ubicacion)) {
          sede.value = ubicacion;
          sede.dispatchEvent(new Event("change"));
        }
        utils.mostrarAlerta("Elige los días nuevos en el calendario. Al publicarla, la anterior se retira.", "info");
      }, 500);
    },

    async retirarPublicacion(publicacionId) {
      if (!await utils.confirmar(`¿Seguro que quieres retirar esta ${utils.nombrePropias()}? Quien se haya postulado dejará de verla.`, "Retirar")) {
        return;
      }

      try {
        await utils.request(`/publicaciones/${publicacionId}`, { method: 'DELETE' });
        utils.mostrarAlerta(`${utils.capitalizar(utils.nombrePropias())} retirada correctamente`, "success");
        // Desde "Mi perfil" (Suplencias / Colaboraciones) se refresca esa lista sin cerrarlo
        if (document.getElementById("modalPerfil").classList.contains("active")) {
          const pestanya = document.querySelector("#modalPerfil .tab-content.active")?.id;
          if (pestanya === "tab-suplencias") return app.perfil.cargarOfertasPropias("suplencia");
          if (pestanya === "tab-colaboraciones") return app.perfil.cargarOfertasPropias("colaboracion");
        }
        await app.publicaciones.cargar();
        await app.ui.actualizarStats();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Navegación (menú de la cuenta y barra de abajo del móvil)
  // ============================================

  navegacion: {
    // En el móvil las pestañas se reparten: Buscar (lista y directorio), Mapa y Tú (lo
    // propio). La zona abierta decide qué pestañas se ven y qué botón de la barra se marca.
    ZONAS: { btnTodas: "buscar", btnPerfiles: "buscar", btnMapa: "mapa", btnPublicaciones: "mias", btnKanban: "mias" },

    marcarZona(btn) {
      const zona = this.ZONAS[btn?.id] || "buscar";
      document.getElementById("filtros").dataset.zona = zona;
      document.querySelectorAll("#barraMovil [data-zona]").forEach(b => {
        const activa = b.dataset.zona === zona;
        b.classList.toggle("activa", activa);
        if (activa) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
      });
    },

    // Abre una de las pestañas desde la barra o el menú, empezando por arriba
    ir(idPestanya) {
      app.modal.cerrarTodosModales();
      window.scrollTo(0, 0);
      document.getElementById(idPestanya).click();
    },

    // "Buscar": la lista, en el apartado que estuviera elegido (también al volver del mapa)
    buscar() {
      app.modal.cerrarTodosModales();
      window.scrollTo(0, 0);
      app.filtros.activarPestanya(document.getElementById("btnTodas"));
      return app.filtros.cambiarTipo();
    },

    alternarMenu(boton) {
      const menu = document.getElementById("menuCuenta");
      if (!menu.hidden) return this.cerrarMenu();
      document.getElementById("notifPanel").style.display = "none";
      menu.hidden = false;
      boton.setAttribute("aria-expanded", "true");
      this._boton = boton;
      menu.querySelector("button").focus({ preventScroll: true });
    },

    // `volver`: devuelve el foco al botón que lo abrió (al cerrar con Esc)
    cerrarMenu(volver = false) {
      const menu = document.getElementById("menuCuenta");
      if (menu.hidden) return;
      menu.hidden = true;
      this._boton?.setAttribute("aria-expanded", "false");
      if (volver) this._boton?.focus();
    },

    // Un número sobre un botón (chat, notificaciones); a cero, no se ve
    contador(elementos, n) {
      elementos.forEach(e => { e.textContent = n > 99 ? "99+" : n; e.hidden = !(n > 0); });
    }
  },

  // ============================================
  // Módulo: Apartados (Todo · Empleo · Suplencias · Colaboraciones)
  // ============================================
  //
  // Los tres apartados en los dos roles, con cuántas hay en cada uno. El número de cada
  // pestaña es lo que sale al pulsarla: en la abierta, el de la búsqueda; en las demás, el
  // de la misma ciudad, radio y especialidad (lo único que se conserva al cambiar).
  // Las suplencias de una clínica son dentistas con días marcados.

  apartados: {
    _totales: null, // { clave, por_tipo } de la búsqueda sin apartado
    _propias: null, // lo mismo, de "Mis ofertas"

    enMias() { return estadoApp.vistaActual === "mis-publicaciones"; },
    campo() { return document.getElementById(this.enMias() ? "filterTipoMisPublicaciones" : "filterTipoPublicacionesClinica"); },

    // [tipo, icono, nombre corto, nombre completo]. Empleo es "oferta" (de una clínica) o
    // "solicitud" (de un dentista), según de quién sea lo que se mira
    lista() {
      const deClinica = (estadoApp.tipoUsuario === "clinica") === this.enMias();
      return [
        ["", "squares-four", "Todo", "Todo"],
        deClinica ? ["oferta", "briefcase", "Empleo", "Ofertas de empleo"] : ["solicitud", "briefcase", "Empleo", "Solicitudes de empleo"],
        ["suplencia", "siren", "Suplencias", "Suplencias"],
        ["colaboracion", "handshake", "Colaboraciones", "Colaboraciones"]
      ];
    },

    pintar() {
      const cont = document.getElementById("apartados");
      // En "Mis solicitudes" (dentista) son pocas y salen todas: ahí no hacen falta
      const visible = ["publicaciones", "suplencias", "colaboraciones"].includes(estadoApp.vistaActual)
        || (this.enMias() && estadoApp.tipoUsuario === "clinica");
      cont.hidden = !visible;
      if (!visible) return;
      const lista = this.lista();
      const clave = lista.map(a => a[0]).join();
      // Los botones se hacen una vez; luego solo cambian el número y el marcado, para no
      // quitarle el foco a quien va con el teclado
      if (cont.dataset.clave !== clave) {
        cont.dataset.clave = clave;
        cont.innerHTML = lista.map(([tipo, icono, corto]) =>
          `<button type="button" class="apartado apartado-${tipo || "todo"}" data-tipo="${tipo}" onclick="app.apartados.elegir('${tipo}')">${ico(icono)}<span>${corto}</span><strong></strong></button>`).join("");
      }
      const elegido = this.campo().value;
      const n = this.numeros();
      cont.querySelectorAll("button").forEach((b, i) => {
        const tipo = b.dataset.tipo;
        b.setAttribute("aria-pressed", String(tipo === elegido));
        b.querySelector("strong").textContent = n ? n[tipo] || 0 : "";
        b.setAttribute("aria-label", n ? `${lista[i][3]}: ${n[tipo] || 0}` : lista[i][3]);
      });
    },

    elegir(tipo) {
      const campo = this.campo();
      if (this.enMias()) {
        campo.value = tipo;
        this.pintar();
        return app.publicaciones.cargar();
      }
      if (campo.value !== tipo) app.filtros.limpiarPropios();
      campo.value = tipo;
      return app.filtros.cambiarTipo();
    },

    // Los filtros que valen para todos los apartados
    comunes() {
      const p = new URLSearchParams();
      const ciudad = app.filtros.ciudadSeleccionada();
      const radioKm = document.getElementById("filterRadio").value;
      const especialidad = document.getElementById("filterEspecialidad").value;
      if (ciudad) p.set("ciudad", ciudad);
      if (ciudad && radioKm) p.set("radioKm", radioKm);
      if (especialidad) p.set("especialidad", especialidad);
      return p;
    },

    _clave() { return `${estadoApp.usuario?.id}|${this.comunes()}`; },

    numeros() {
      const datos = this.enMias() ? this._propias : this._totales;
      if (!datos || datos.clave !== (this.enMias() ? estadoApp.usuario?.id : this._clave())) return null;
      const n = { ...datos.por_tipo };
      n[""] = Object.values(n).reduce((a, b) => a + b, 0);
      if (!this.enMias() && this._abierto && this._abierto.tipo === this.campo().value) n[this._abierto.tipo] = this._abierto.total;
      return n;
    },

    // Tras cada búsqueda. En "Todo" ya se han contado las tres (`porTipo`); en un apartado
    // suelto se piden las demás, salvo que se acaben de contar con los mismos filtros.
    async actualizar(porTipo) {
      const tipo = this.campo().value;
      const clave = this._clave();
      if (!tipo) {
        this._abierto = null;
        this._totales = { clave, por_tipo: porTipo, en: Date.now() };
        return this.pintar();
      }
      this._abierto = { tipo, total: porTipo[tipo] || 0 };
      this.pintar();
      if (this._totales?.clave === clave && Date.now() - this._totales.en < 60000) return;
      const esClinica = estadoApp.tipoUsuario === "clinica";
      const params = this.comunes();
      params.set("tipo", esClinica ? "solicitud,colaboracion" : "oferta,suplencia,colaboracion");
      params.set("autor", esClinica ? "dentista" : "clinica");
      try {
        const [resumen, ...dentistas] = await Promise.all([
          utils.request(`/publicaciones/resumen?${params}`),
          ...(esClinica ? ["suplencia", "colaboracion"].map(a => app.publicaciones.dentistasDisponibles(a)) : [])
        ]);
        if (clave !== this._clave()) return; // han cambiado los filtros mientras tanto
        const por = { ...resumen.por_tipo };
        dentistas.flat().forEach(d => { por[d.apartado] = (por[d.apartado] || 0) + 1; });
        this._totales = { clave, por_tipo: por, en: Date.now() };
        this.pintar();
      } catch (error) {
        console.error("No se pudieron contar los apartados:", error); // las pestañas siguen, sin número
      }
    },

    // "Mis ofertas": las activas y las caducadas (que salen al final para renovarlas)
    async actualizarPropias(caducadas) {
      if (estadoApp.tipoUsuario !== "clinica") return;
      const id = estadoApp.usuario.id;
      try {
        const resumen = await utils.request(`/publicaciones/resumen?usuario_id=${id}`);
        const por = { ...resumen.por_tipo };
        caducadas.forEach(p => { por[p.tipo] = (por[p.tipo] || 0) + 1; });
        this._propias = { clave: id, por_tipo: por };
        this.pintar();
      } catch (error) {
        console.error("No se pudieron contar las propias:", error);
      }
    }
  },

  // ============================================
  // Módulo: Filtros
  // ============================================

  filtros: {
    // Recarga la lista según la vista activa: en "Dentistas" (perfiles) recarga los
    // perfiles; en el resto, las publicaciones. Los filtros de Ciudad, Radio y
    // Especialidad, comunes a ambas, cuelgan de aquí.
    buscar() {
      if (estadoApp.vistaActual === "perfiles") return app.perfiles.cargar();
      return app.publicaciones.cargar();
    },

    // La búsqueda de la contraparte —sus perfiles y sus publicaciones ("todas")— usa la
    // misma búsqueda reducida en los dos roles: Ciudad (de una lista), Radio y
    // Especialidad. La clínica busca dentistas; el dentista, clínicas.
    vistaReducida() {
      return estadoApp.vistaActual === "perfiles" || estadoApp.vistaActual === "publicaciones";
    },

    // La ciudad elegida: la misma en todas las vistas, para que se conserve al cambiar de
    // apartado. Lo usan el listado y la exportación, para que miren lo mismo.
    ciudadSeleccionada() {
      return document.getElementById("filterCiudadLista")?.value || "";
    },

    // En las búsquedas reducidas se dejan solo Ciudad, Radio y Especialidad; el resto de
    // filtros se ocultan y se vacían (si no, seguirían filtrando sin verse). En las demás
    // vistas se muestran todos (Equipamiento/Certificación dependen del rol), salvo
    // "Suplencias", que tiene su propio subconjunto reducido (ver más abajo).
    configurarFiltrosVista() {
      this._configurarGrupos();
      this.sincronizarMas();
    },

    _configurarGrupos() {
      const reducida = this.vistaReducida();
      const esSuplencias = estadoApp.vistaActual === "suplencias";
      const grupoDe = (id) => { const el = document.getElementById(id); return el && el.closest(".filter-group"); };
      const set = (id, visible) => { const g = grupoDe(id); if (g) g.style.display = visible ? "" : "none"; };

      // En "Mis ofertas" y "Mis Postulaciones" no se busca nada: son las propias. Se esconde
      // la fila de filtros entera (la clínica elige apartado entre las suyas arriba).
      const mias = estadoApp.vistaActual === "mis-publicaciones";
      const sinBusqueda = mias || estadoApp.vistaActual === "mis-postulaciones";
      document.getElementById("filterRow").style.display = sinBusqueda ? "none" : "";
      if (!mias) document.getElementById("filterTipoMisPublicaciones").value = "";

      // El apartado elegido. Suplencias y colaboraciones son vistas propias (calendario,
      // días, "encajan con mi disponibilidad"); empleo y "Todo", la lista normal.
      const elTipoPC = document.getElementById("filterTipoPublicacionesClinica");
      if (estadoApp.vistaActual === "suplencias") elTipoPC.value = "suplencia";
      else if (estadoApp.vistaActual === "colaboraciones") elTipoPC.value = "colaboracion";
      else if (estadoApp.vistaActual !== "publicaciones" || ["suplencia", "colaboracion"].includes(elTipoPC.value)) elTipoPC.value = "";
      app.apartados.pintar();
      if (sinBusqueda) return;

      // "Suplencias" deja Ciudad, Radio y Especialidad (arriba del todo, ya van antes
      // que el resto en el propio formulario) más fechas/disponibilidad/orden; el resto
      // (Buscar, Contrato, Jornada, Equipamiento/Certificación, Retribución, Salario y
      // Años de experiencia) se esconde.
      const ocultos = ["filterQ", "filterContrato", "filterJornada", "filterRetribucion",
                       "filterSalarioMin", "filterExperienciaMin"];
      ocultos.forEach(id => set(id, !reducida && !esSuplencias));

      // Empleo (Tipo = ofertas / solicitudes de empleo): jornada y, en la búsqueda de una
      // clínica, cuándo pueden empezar los dentistas. Van también en la lista reducida.
      const tipoElegido = document.getElementById("filterTipoPublicacionesClinica")?.value;
      const empleo = estadoApp.vistaActual === "publicaciones" && ["oferta", "solicitud"].includes(tipoElegido);
      if (empleo) set("filterJornada", true);
      // Fuera de empleo, la jornada no cabe en la fila: va con "Más filtros"
      grupoDe("filterJornada").classList.toggle("filtro-siempre-plegado", !empleo);
      const conIncorporacion = empleo && estadoApp.tipoUsuario === "clinica";
      set("filterIncorporacion", conIncorporacion);
      if (!conIncorporacion && document.getElementById("filterIncorporacion")?.value) {
        document.getElementById("filterIncorporacion").value = "";
        this.cambiarIncorporacion(false);
      }
      // El orden (recientes, salario, relevancia…) es de ofertas y solicitudes: no de los
      // dentistas que salen en las suplencias de una clínica
      set("filterOrden", !reducida && !(esSuplencias && estadoApp.tipoUsuario === "clinica"));

      set("filterEquipamiento", !reducida && !esSuplencias && estadoApp.tipoUsuario === "dentista");
      set("filterCertificacion", !reducida && !esSuplencias && estadoApp.tipoUsuario === "clinica");
      set("filterRadio", true);
      set("filterEspecialidad", true);

      if (reducida || esSuplencias) {
        // Un filtro oculto con valor filtraría a escondidas.
        ocultos.filter(id => !(empleo && id === "filterJornada")).forEach(id => {
          const el = document.getElementById(id);
          if (el && el.value) el.value = "";
        });
      }
      if (reducida) {
        // El orden vuelve al de por defecto, que en estas vistas es por ciudad.
        const orden = document.getElementById("filterOrden");
        if (orden && orden.value !== "recientes") orden.value = "recientes";
      }
    },

    // "Más filtros": abre los que no caben en la fila. El número dice cuántos de los
    // plegados están filtrando, para que ninguno actúe sin verse.
    masAbiertos: false,
    alternarMas() {
      this.masAbiertos = !this.masAbiertos;
      this.sincronizarMas();
    },

    sincronizarMas() {
      const barra = document.getElementById("barraBusqueda");
      const boton = document.getElementById("btnMasFiltros");
      if (!barra || !boton) return;
      const movil = window.matchMedia("(max-width: 767px)").matches;
      const plegados = [...document.querySelectorAll(`.filtros-mas .filter-group, ${movil ? ".filtro-plegable" : ".filtro-siempre-plegado"}`)]
        .filter(g => g.style.display !== "none");
      if (!plegados.length) this.masAbiertos = false;
      const activos = plegados.filter(g => {
        if (g.id === "filterDiasGroup") return this.diasElegidos().length > 0;
        const c = g.querySelector("input, select");
        return c && (c.type === "checkbox" ? c.checked : c.value && !(c.id === "filterOrden" && c.value === "recientes"));
      }).length;
      barra.classList.toggle("abierta", this.masAbiertos);
      barra.classList.toggle("sin-mas", !plegados.some(g => g.closest(".filtros-mas")));
      barra.classList.toggle("sin-filtros", document.getElementById("filterRow").style.display === "none");
      boton.style.display = plegados.length ? "" : "none";
      boton.setAttribute("aria-expanded", this.masAbiertos);
      const texto = this.masAbiertos ? "Menos filtros" : "Más filtros";
      boton.setAttribute("aria-label", activos ? `${texto} (${activos} en uso)` : texto);
      boton.innerHTML = `${ico("sliders-horizontal")}<span>${texto}</span>${activos ? `<strong>${activos}</strong>` : ""}`;
    },

    // Rellena el desplegable de ciudad con las que hay en la vista actual: las de los
    // dentistas, o las de sus publicaciones. Cada una con su número, y el total en
    // "Todas las ciudades". Conserva la elección si sigue existiendo.
    async cargarCiudadesLista() {
      const sel = document.getElementById("filterCiudadLista");
      if (!sel) return;
      // La contraparte según el rol: la clínica busca dentistas/solicitudes; el dentista,
      // clínicas/ofertas.
      const esClinica = estadoApp.tipoUsuario === "clinica";
      const rolContraparte = esClinica ? "dentista" : "clinica";
      // Lo mismo que la búsqueda con el tipo elegido, para que las ciudades y sus números
      // coincidan con lo que luego sale. En la de una clínica, "Todos los tipos" incluye a
      // los dentistas que salen por su perfil (sus días y su semana).
      const tipoElegido = document.getElementById("filterTipoPublicacionesClinica")?.value || "";
      // Suplencias y Colaboraciones, también por separado, los incluyen.
      const filtroContraparte = esClinica
        ? (tipoElegido
          ? `tipo=${tipoElegido}&autor=dentista${tipoElegido === "solicitud" ? "" : `&perfiles=${tipoElegido}`}`
          : "tipo=solicitud,colaboracion&autor=dentista&perfiles=suplencia,colaboracion")
        : `tipo=${tipoElegido || "oferta,suplencia,colaboracion"}&autor=clinica`;
      const url = estadoApp.vistaActual === "perfiles"
        ? `/perfiles/ciudades?rol=${rolContraparte}`
        : `/publicaciones/ciudades?${filtroContraparte}`;
      const peticion = this._peticionCiudades = (this._peticionCiudades || 0) + 1;
      try {
        const data = await utils.request(url);
        if (peticion !== this._peticionCiudades) return; // se ha cambiado de apartado mientras tanto
        const conDatos = data.ciudades || [];
        const yaListadas = new Set(conDatos.map(c => c.ciudad));

        const catalogo = window.MUNICIPIOS_ES || [];
        const provinciaDe = new Map();
        catalogo.forEach(m => { if (!provinciaDe.has(m.m)) provinciaDe.set(m.m, m.p); });
        const etiqueta = utils.ciudadConProvincia;

        const otras = catalogo
          .filter(m => !yaListadas.has(m.m))
          .sort((a, b) => a.m.localeCompare(b.m, "es"));

        const opcion = (valor, texto) =>
          `<option value="${utils.escapeHtml(valor)}">${utils.escapeHtml(texto)}</option>`;
        const rotuloGrupo = estadoApp.vistaActual === "perfiles"
          ? (esClinica ? "Con dentistas" : "Con clínicas")
          : `Con ${utils.nombreAjenas(true)}`;

        const elegida = sel.value;
        sel.innerHTML =
          `<option value="">${utils.escapeHtml(
            data.total != null ? `Todas las ciudades · ${data.total}` : "Todas las ciudades"
          )}</option>` +
          (conDatos.length
            ? `<optgroup label="${rotuloGrupo}">` +
              conDatos.map(c => opcion(c.ciudad, `${etiqueta(c.ciudad, provinciaDe.get(c.ciudad))} · ${c.total}`)).join("") +
              `</optgroup>`
            : "") +
          (otras.length
            ? `<optgroup label="Resto de ciudades">` +
              otras.map(m => opcion(m.m, etiqueta(m.m, m.p))).join("") +
              `</optgroup>`
            : "");
        sel.value = elegida;
      } catch (error) {
        console.error("Error al cargar las ciudades:", error);
      }
    },

    // Muestra u oculta los filtros propios de la vista de suplencias (fechas, "encaja
    // con mi disponibilidad" y el conmutador Lista/Calendario) según
    // estadoApp.filtros.verSuplencias. Al salir de suplencias, además, limpia esos
    // filtros y vuelve a la lista. Se llama tanto desde publicaciones.cargar() como al
    // cambiar a otras vistas (Mis Publicaciones, Mis Postulaciones…) que no pasan por ella.
    sincronizarUISuplencias() {
      const grupoDias = document.getElementById("filterDiasGroup");
      if (grupoDias) {
        grupoDias.style.display = estadoApp.filtros.verSuplencias ? "block" : "none";
        if (!estadoApp.filtros.verSuplencias && this.diasElegidos().length) this.fijarDias([]);
      }
      // Colaboraciones: día de la semana y turno. El turno habla de lo que sale: el que
      // NECESITA la clínica en sus colaboraciones; el que PUEDE hacer el dentista en las suyas.
      const verColab = !!estadoApp.filtros.verColaboraciones;
      ["filterDiaSemana", "filterTurno"].forEach(id => {
        document.getElementById(`${id}Group`).style.display = verColab ? "block" : "none";
        if (!verColab) document.getElementById(id).value = "";
      });
      const textoTurno = estadoApp.tipoUsuario === "clinica" ? "Turno que puedes hacer" : "Turno que necesitas";
      document.getElementById("filterTurnoLabel").textContent = textoTurno;
      document.getElementById("filterTurno").options[0].textContent = textoTurno;
      // "Encajan con mi disponibilidad": solo para el dentista en suplencias o colaboraciones
      const grupoDisp = document.getElementById("filterMiDisponibilidadGroup");
      if (grupoDisp) {
        const mostrar = (estadoApp.filtros.verSuplencias || estadoApp.filtros.verColaboraciones) && estadoApp.tipoUsuario === 'dentista';
        grupoDisp.style.display = mostrar ? "block" : "none";
        if (!mostrar) document.getElementById("filterMiDisponibilidad").checked = false;
      }
      // Calendario mensual de suplencias (no en el mapa): el dentista ve las ofertas de
      // suplencia de cada día; la clínica, los dentistas que lo tienen libre
      const conCalendarioSupl = estadoApp.filtros.verSuplencias && !estadoApp.enMapa;
      const toggleVista = document.getElementById("suplenciasVistaToggle");
      if (toggleVista) {
        toggleVista.style.display = conCalendarioSupl ? "flex" : "none";
        // Al salir de suplencias, garantizar que se ve la lista y no el calendario
        if (!conCalendarioSupl) {
          document.getElementById("suplenciasCalendarioContainer").style.display = "none";
          document.getElementById("publicacionesContainer").style.display = "";
          document.getElementById("btnVistaLista")?.classList.add("active");
          document.getElementById("btnVistaCalendario")?.classList.remove("active");
        }
      }
      const toggleVistaColab = document.getElementById("colaboracionesVistaToggle");
      if (toggleVistaColab) {
        const conCalendarioColab = estadoApp.filtros.verColaboraciones && !estadoApp.enMapa;
        toggleVistaColab.style.display = conCalendarioColab ? "flex" : "none";
        // Al salir de colaboraciones, garantizar que se ve la lista y no el calendario
        if (!conCalendarioColab) {
          document.getElementById("colaboracionesCalendarioContainer").style.display = "none";
          document.getElementById("publicacionesContainer").style.display = "";
          document.getElementById("btnVistaListaColab")?.classList.add("active");
          document.getElementById("btnVistaCalendarioColab")?.classList.remove("active");
        }
      }

      // Ajustar también qué filtros se muestran según la vista (la barra es compartida)
      this.configurarFiltrosVista();
    },

    // "Incorporación": la fecha solo se pide con "Antes de una fecha"
    cambiarIncorporacion(buscar = true) {
      const fecha = document.getElementById("filterIncorporacionFecha");
      const conFecha = document.getElementById("filterIncorporacion").value === "fecha";
      fecha.style.display = conFecha ? "" : "none";
      fecha.min = app.calendario.hoyISO();
      if (!conFecha) fecha.value = "";
      if (buscar) app.publicaciones.cargar();
    },

    // 'YYYY-MM-DD' de "Incorporación" (hoy si es inmediata), o ""
    fechaIncorporacion() {
      const modo = document.getElementById("filterIncorporacion")?.value;
      if (modo === "inmediata") return app.calendario.hoyISO();
      if (modo === "fecha") return document.getElementById("filterIncorporacionFecha").value || "";
      return "";
    },

    // ---- Filtro "Días" de suplencias: calendario de selección múltiple en un desplegable ----

    // Días elegidos ([] si no hay ninguno o aún no se ha abierto)
    diasElegidos() {
      return app.calendario.obtener("filterDiasCal");
    },

    _prepararDias() {
      if (app.calendario._inst.filterDiasCal) return;
      app.calendario.crear("filterDiasCal", { seleccion: [], onChange: () => { this._pintarBotonDias(); app.publicaciones.cargar(); } });
      // Se cierra al pinchar fuera. Se mira la ruta del evento y no el destino: el
      // calendario se repinta al marcar un día y el destino queda suelto.
      document.addEventListener("click", (e) => {
        const panel = document.getElementById("filterDiasPanel");
        if (panel && !panel.hidden && !e.composedPath().includes(document.getElementById("filterDiasGroup"))) panel.hidden = true;
      });
    },

    _pintarBotonDias() {
      const dias = this.diasElegidos();
      document.getElementById("filterDiasBtn").textContent = !dias.length ? "Cualquier día"
        : dias.length <= 3 ? dias.map(d => utils.formatearDia(d)).join(", ")
        : `${dias.length} días (${utils.formatearDia(dias[0])} – ${utils.formatearDia(dias[dias.length - 1])})`;
    },

    abrirDias() {
      this._prepararDias();
      const panel = document.getElementById("filterDiasPanel");
      panel.hidden = !panel.hidden;
      if (panel.hidden) return;
      document.getElementById("filterDiasAyuda").textContent = estadoApp.tipoUsuario === "clinica"
        ? "Marca uno o varios días. Salen los dentistas libres alguno de ellos."
        : "Marca uno o varios días. Salen las suplencias que incluyen alguno de ellos.";
      // Que quepa en pantalla: si se sale por la derecha, se desplaza a la izquierda,
      // sin salirse tampoco por ese lado
      panel.style.left = "0px";
      const margen = 16;
      const r = panel.getBoundingClientRect();
      const grupo = document.getElementById("filterDiasGroup").getBoundingClientRect();
      panel.style.left = `${Math.max(Math.min(0, window.innerWidth - margen - r.right), margen - grupo.left)}px`;
    },

    cerrarDias() {
      document.getElementById("filterDiasPanel").hidden = true;
    },

    // Fija los días (también desde el calendario mensual de suplencias) sin buscar
    fijarDias(dias) {
      this._prepararDias();
      app.calendario.fijar("filterDiasCal", dias);
      this._pintarBotonDias();
    },

    borrarDias() {
      this.fijarDias([]);
      app.publicaciones.cargar();
    },

    // Apartado elegido. Suplencias y colaboraciones abren su vista (con calendario y sus
    // filtros); lo demás es la lista normal acotada al tipo elegido.
    cambiarTipo() {
      const valor = document.getElementById("filterTipoPublicacionesClinica").value;
      // La búsqueda es la misma en la lista y en el mapa: se queda en la pestaña abierta
      const btn = document.getElementById(estadoApp.enMapa ? "btnMapa" : "btnTodas");
      if (valor === "suplencia") return this.mostrarSuplencias(btn);
      if (valor === "colaboracion") return this.mostrarColaboraciones(btn);
      return this.mostrarTodas(btn, valor);
    },

    // Quita los filtros propios de un apartado (jornada, días, turno, contrato…). Ciudad,
    // radio y especialidad valen para todos y se conservan.
    limpiarPropios() {
      document.querySelectorAll("#filterRow input, #filterRow select").forEach(c => {
        if (["filterCiudadLista", "filterRadio", "filterEspecialidad"].includes(c.id)) return;
        if (c.type === "checkbox") c.checked = false;
        else c.value = c.id === "filterOrden" ? "recientes" : "";
      });
      this.cambiarIncorporacion(false);
      if (this.diasElegidos().length) this.fijarDias([]);
    },

    // Marca la pestaña abierta. "Mapa" enseña la búsqueda en el mapa en vez de en lista
    // (estadoApp.enMapa); cualquier otra pestaña vuelve a la lista.
    activarPestanya(btn) {
      document.querySelectorAll(".tipo-toggle button").forEach(b => {
        b.classList.toggle("active", b === btn);
        if (b === btn) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
      });
      estadoApp.enMapa = !!btn && btn.id === "btnMapa";
      app.navegacion.marcarZona(btn);
      app.mapa.sincronizarVista();
    },

    mostrarTodas(btn, tipoElegido) {
      estadoApp.filtros.soloMias = false;
      estadoApp.filtros.verSuplencias = false;
      estadoApp.filtros.verColaboraciones = false;
      estadoApp.vistaActual = "publicaciones";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      // Actualizar título de filtros
      const filtersTitle = document.getElementById("filtrosTitle");
      if (estadoApp.tipoUsuario === 'clinica') {
        filtersTitle.textContent = "Dentistas";
      } else {
        filtersTitle.textContent = "";
      }

      // Si se llega desde los apartados, se conserva el elegido
      const elTipo = document.getElementById("filterTipoPublicacionesClinica");
      if (tipoElegido !== undefined) elTipo.value = tipoElegido;
      else if (["suplencia", "colaboracion"].includes(elTipo.value)) elTipo.value = "";

      // "Publicaciones" (la clínica ve solicitudes de dentistas; el dentista, ofertas de
      // clínicas): la ciudad se elige de la lista en los dos roles, contada según el tipo
      this.cargarCiudadesLista();

      app.publicaciones.cargar();
    },

    mostrarPerfiles(btn) {
      estadoApp.filtros.soloMias = false;
      estadoApp.filtros.verSuplencias = false;
      estadoApp.filtros.verColaboraciones = false;
      estadoApp.vistaActual = "perfiles";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      const filtersTitle = document.getElementById("filtrosTitle");
      filtersTitle.textContent = estadoApp.tipoUsuario === 'clinica' ? "Dentistas" : "Clínicas";
      filtersTitle.style.display = "block";

      // La ciudad se elige de una lista (búsqueda reducida) en los dos roles
      this.cargarCiudadesLista();

      this.sincronizarUISuplencias();
      app.perfiles.cargar();
    },

    mostrarMisPublicaciones(btn) {
      estadoApp.filtros.soloMias = true;
      estadoApp.filtros.verSuplencias = false;
      estadoApp.filtros.verColaboraciones = false;
      estadoApp.vistaActual = "mis-publicaciones";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      const filtersTitle = document.getElementById("filtrosTitle");
      if (estadoApp.tipoUsuario === 'clinica') {
        filtersTitle.textContent = "";
      } else {
        filtersTitle.textContent = "";
      }

      app.publicaciones.cargar();
    },

    async mostrarKanban(btn) {
      estadoApp.filtros.soloMias = false;
      estadoApp.filtros.verSuplencias = false;
      estadoApp.filtros.verColaboraciones = false;
      estadoApp.vistaActual = "mis-postulaciones";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      const filtersTitle = document.getElementById("filtrosTitle");
      filtersTitle.textContent = "Mis Postulaciones";
      filtersTitle.style.display = "block";

      this.sincronizarUISuplencias();
      await app.kanban.render();
    },

    mostrarSuplencias(btn) {
      estadoApp.filtros.soloMias = false;
      estadoApp.filtros.verSuplencias = true;
      estadoApp.filtros.verColaboraciones = false;
      estadoApp.vistaActual = "suplencias";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      const filtersTitle = document.getElementById("filtrosTitle");
      filtersTitle.textContent = estadoApp.tipoUsuario === "clinica"
        ? "Suplencias: dentistas con días disponibles"
        : "Suplencias y turnos sueltos";
      filtersTitle.style.display = "block";

      // Entrar siempre en modo lista (por si se quedó abierto el calendario)
      document.getElementById("suplenciasCalendarioContainer").style.display = "none";
      document.getElementById("publicacionesContainer").style.display = "";
      document.getElementById("btnVistaLista")?.classList.add("active");
      document.getElementById("btnVistaCalendario")?.classList.remove("active");

      // Se devuelve la promesa para poder esperar a que el listado esté pintado
      // (quien llega desde una notificación necesita saber cuándo puede llevar la
      // vista hasta él; antes de cargar no hay altura a la que desplazarse).
      document.getElementById("filterTipoPublicacionesClinica").value = "suplencia";
      this.cargarCiudadesLista();

      return app.publicaciones.cargar();
    },

    // Igual que mostrarSuplencias, pero para "Colaboración": la ven los dos roles (a
    // quien publica se le postula el tipo contrario), sin calendario mensual (es un
    // patrón semanal, no fechas concretas).
    mostrarColaboraciones(btn) {
      estadoApp.filtros.soloMias = false;
      estadoApp.filtros.verSuplencias = false;
      estadoApp.filtros.verColaboraciones = true;
      estadoApp.vistaActual = "colaboraciones";
      app.exportar.actualizarBoton();
      this.activarPestanya(btn);

      const filtersTitle = document.getElementById("filtrosTitle");
      filtersTitle.textContent = "Colaboraciones";
      filtersTitle.style.display = "block";

      // Entrar siempre en modo lista (por si se quedó abierto el calendario)
      document.getElementById("colaboracionesCalendarioContainer").style.display = "none";
      document.getElementById("publicacionesContainer").style.display = "";
      document.getElementById("btnVistaListaColab")?.classList.add("active");
      document.getElementById("btnVistaCalendarioColab")?.classList.remove("active");

      document.getElementById("filterTipoPublicacionesClinica").value = "colaboracion";
      this.cargarCiudadesLista();

      return app.publicaciones.cargar();
    },
  },

  // ============================================
  // Módulo: Modal
  // ============================================

  modal: {
    cerrarTodosModales() {
      // Al cerrarlo todo, el detalle deja de estar apilado sobre nada
      document.getElementById("modalDetalle")?.classList.remove("modal-encima");

      // Cerrar todos los modales abiertos, sean los que sean (antes había una lista a mano
      // que se quedaba corta: "Mi perfil" o "Dentistas disponibles" no se cerraban con Esc)
      // El aviso ("Postulación enviada") no: sale a la vez que se cierra lo que lo provocó.
      const modales = [...document.querySelectorAll(".modal.active:not(#modalAlerta)")].map(m => m.id).filter(Boolean);
      modales.forEach(id => {
        const modal = document.getElementById(id);
        if (modal) {
          modal.classList.remove("active");
          modal.style.display = "none";
          modal.style.pointerEvents = "none";
          modal.style.opacity = "0";
          modal.style.visibility = "hidden";
          modal.style.zIndex = "-1";
        }
      });

      // Limpiar any stray overlays
      document.querySelectorAll(".modal").forEach(modal => {
        if (!modal.classList.contains("active")) {
          modal.style.display = "none";
          modal.style.pointerEvents = "none";
          modal.style.visibility = "hidden";
          modal.style.zIndex = "-1";
        }
      });

      // Asegurar que body no tenga estilos bloqueantes
      document.body.style.overflow = "";
      document.body.style.pointerEvents = "auto";
    },

    // Esc o un clic fuera: lo mismo que la X de la ventana que está delante. Un aviso sobre
    // un formulario a medias se quita solo él, y lo escrito debajo sigue ahí.
    cerrarLaDeDelante() {
      const abiertas = [...document.querySelectorAll(".modal.active")];
      const delante = abiertas.find(m => m.id === "modalAlerta")
        || abiertas.find(m => m.classList.contains("modal-encima"))
        || abiertas[abiertas.length - 1];
      delante?.querySelector(".close-btn").click();
    },

    // Popup simple para avisos sin acción asociada (solo un mensaje y una X para
    // cerrarlo), a diferencia de utils.mostrarAlerta que es una barra que desaparece
    // sola: aquí el usuario decide cuándo se quita.
    mostrarAvisoInfo(mensaje, titulo = "Aviso") {
      document.getElementById("avisoInfoTitulo").textContent = titulo;
      document.getElementById("avisoInfoMensaje").textContent = mensaje;
      document.getElementById("modalAvisoInfo").classList.add("active");
    },

    cerrarAvisoInfo() {
      document.getElementById("modalAvisoInfo").classList.remove("active");
    },

    abrirPublicar() {
      estadoApp.reemplazaSuplencia = null;
      if (!estadoApp.token) {
        utils.mostrarAlerta("Debes iniciar sesión para publicar", "error");
        return;
      }

      const esClinica = estadoApp.tipoUsuario === 'clinica';

      // Mostrar/ocultar tabs según tipo de usuario. "Colaboración" de momento solo la
      // publica la clínica: un dentista publicándola (ofreciendo su propia
      // disponibilidad) no tiene un caso de uso claro todavía, así que no se le ofrece
      // esa pestaña (sigue pudiendo verlas y postularse desde "Colaboraciones").
      document.getElementById("tabsPublicar").style.display = esClinica ? "flex" : "none"; // el dentista solo tiene una
      document.getElementById("tabBtnOferta").style.display = esClinica ? "inline-block" : "none";
      document.getElementById("tabBtnSuplencia").style.display = esClinica ? "inline-block" : "none";
      document.getElementById("tabBtnSolicitud").style.display = esClinica ? "none" : "inline-block";
      document.getElementById("tabBtnColaboracion").style.display = esClinica ? "inline-block" : "none";

      document.getElementById("tab-oferta").classList.toggle("active", esClinica);
      document.getElementById("tab-suplencia").classList.remove("active");
      document.getElementById("tab-solicitud").classList.toggle("active", !esClinica);
      document.getElementById("tab-colaboracion").classList.remove("active");
      document.getElementById("tabBtnOferta").classList.toggle("active", esClinica);
      document.getElementById("tabBtnSuplencia").classList.remove("active");
      document.getElementById("tabBtnSolicitud").classList.toggle("active", !esClinica);
      document.getElementById("tabBtnColaboracion").classList.remove("active");

      if (esClinica) {
        // Empresa elige entre Oferta fija, Suplencia o Colaboración
        document.getElementById("colaboracionClinicaBloque").style.display = "block";
        document.getElementById("colaboracionClinicaContacto").style.display = "block";
        document.getElementById("colaboracionPreguntasGroup").style.display = "block";
        document.getElementById("colaboracionDentistaContacto").style.display = "none";
        app.publicaciones.cargarEspecialidadesPublicar('colaboracion');
        app.diasSemana.crear('colaboracionDiasSemana', {});
        app.publicaciones.toggleRetribucion('colaboracion');

        app.publicaciones.cargarEspecialidadesPublicar('oferta');
        app.publicaciones.cargarEspecialidadesPublicar('suplencia');
        app.sedes.cargarEnSelector('oferta');
        app.sedes.cargarEnSelector('suplencia');
        app.sedes.cargarEnSelector('colaboracion');
        app.catalogos.renderizarEquipamientoPublicar('oferta');
        app.catalogos.renderizarEquipamientoPublicar('suplencia');
        app.catalogos.renderizarEquipamientoPublicar('colaboracion');
        app.publicaciones.toggleRetribucion('oferta');
        app.publicaciones.toggleRetribucion('suplencia');
        app.calendario.crear("suplenciaCalendario", {});
        document.getElementById("suplenciaRangoDesde").value = "";
        document.getElementById("suplenciaRangoHasta").value = "";
        utils.ponerTexto(document.getElementById("modalPublicarTitle"), this.tituloPublicar("oferta"));
      } else {
        // Candidato: solo Solicitud (Colaboración no se ofrece a este rol)
        utils.ponerTexto(document.getElementById("modalPublicarTitle"), this.tituloPublicar("solicitud"));
        app.publicaciones.cargarEspecialidadesPublicar('solicitud').then(() => app.publicaciones.rellenarSolicitudDesdePerfil());
      }

      // La colaboración la publican los dos: el botón dice oferta o solicitud según quién
      const enviarColaboracion = document.getElementById("colaboracionSubmit");
      if (enviarColaboracion) {
        enviarColaboracion.textContent = `Publicar ${utils.nombrePropias()}`;
        enviarColaboracion.setAttribute("data-tooltip", `Publicar esta ${utils.nombrePropias()} de colaboración`);
      }

      document.getElementById("modalPublicar").classList.add("active");
    },

    cerrarPublicar() {
      document.getElementById("modalPublicar").classList.remove("active");
    },

    abrirAuthEmpresa() {
      app.ciudades.montar(document.getElementById("regCiudadEmp"), document.getElementById("regProvinciaEmp"), document.getElementById("regProvinciaLabelEmp"));
      document.getElementById("modalAuthEmpresa").classList.add("active");
    },

    cerrarAuthEmpresa() {
      document.getElementById("modalAuthEmpresa").classList.remove("active");
    },

    abrirAuthCandidato() {
      app.ciudades.montar(document.getElementById("regCiudadCand"), document.getElementById("regProvinciaCand"), document.getElementById("regProvinciaLabelCand"));
      document.getElementById("modalAuthCandidato").classList.add("active");
    },

    cerrarAuthCandidato() {
      document.getElementById("modalAuthCandidato").classList.remove("active");
    },

    abrirPerfil() {
      document.getElementById("modalPerfil").classList.add("active");
      app.perfil.cargar();
    },

    cerrarPerfil() {
      document.getElementById("modalPerfil").classList.remove("active");
      // Los pasos de perfil/disponibilidad/CV/sedes se editan aquí: refrescar el onboarding
      app.onboarding.refrescar();
      // y la ciudad también (el aviso de "Falta tu ciudad")
      app.ciudad.refrescarAviso();
    },

    switchTab(tab) {
      document.querySelectorAll("#modalPublicar .tab-content").forEach(el => el.classList.remove("active"));
      document.querySelectorAll("#modalPublicar .tab-btn").forEach(el => el.classList.remove("active"));

      document.getElementById(`tab-${tab}`).classList.add("active");
      // El botón de la pestaña, también cuando se cambia desde código (sin clic)
      const boton = { oferta: "tabBtnOferta", suplencia: "tabBtnSuplencia", solicitud: "tabBtnSolicitud", colaboracion: "tabBtnColaboracion" }[tab];
      document.getElementById(boton)?.classList.add("active");

      utils.ponerTexto(document.getElementById("modalPublicarTitle"), this.tituloPublicar(tab));
    },

    // Título de la ventana de publicar: lo que publica una clínica es una oferta y lo que
    // publica un dentista, una solicitud; la pestaña dice de qué tipo
    tituloPublicar(tab) {
      const nombre = utils.nombrePropias();
      return {
        oferta: `[[briefcase]] Publicar ${nombre} de empleo`,
        solicitud: `[[briefcase]] Publicar ${nombre} de empleo`,
        suplencia: `[[siren]] Publicar ${nombre} de suplencia`,
        colaboracion: `[[handshake]] Publicar ${nombre} de colaboración`
      }[tab] || `Publicar ${nombre}`;
    },

    abrirDetalleConManejo(publicacion, soloVer = false) {
      this.abrirDetalle(publicacion, soloVer).catch(error => {
        console.error("Error al cargar detalles:", error);
        utils.mostrarAlerta(`Error al cargar el detalle de la ${utils.nombrePublicacion(publicacion && publicacion.usuario_tipo)}`, "error");
      });
    },

    // Tarjeta de compatibilidad. El porcentaje NUNCA va solo: se enseña siempre con
    // el desglose por dimensión, que es lo que lo hace accionable (y lo que evita
    // que parezca un modelo entrenado que no es). Si el backend dice que no hay
    // cobertura suficiente (porcentaje null), no se muestra número: se pide el dato.
    // `opts.contraparte`: con quién se compara ("esta clínica" para un dentista,
    // "este dentista" para una clínica). `opts.ladoViewer`: qué valor de `falta`
    // corresponde a quien mira ('dentista' | 'clinica'), para redactar bien el aviso
    // de datos que faltan.
    renderCompatibilidad(compat, opts = {}) {
      if (!compat || !Array.isArray(compat.dimensiones)) return "";

      const contraparte = opts.contraparte || "esta clínica";
      const ladoViewer = opts.ladoViewer || "dentista";

      const ICONOS = { coincide: "check-circle", parcial: "circle-half", discrepa: "x-circle", sin_datos: "minus-circle" };

      // Marca las dimensiones que el dentista ha priorizado, para que el desglose
      // explique por qué el % se inclina hacia unas cosas más que otras.
      const MARCA_PRIORIDAD = {
        alta: `<small title="Le das mucha importancia">${ico('arrow-up')} priorizas</small>`,
        baja: `<small title="Le das poca importancia">${ico('arrow-down')} menos</small>`
      };

      const filas = `<ul class="compat-filas">${compat.dimensiones.map(d => `
        <li class="compat-${ICONOS[d.estado] ? d.estado : "sin_datos"}">${ico(ICONOS[d.estado] || "minus-circle")}
          <strong>${utils.escapeHtml(d.etiqueta)} ${MARCA_PRIORIDAD[d.prioridad] || ""}</strong>
          <span>${utils.escapeHtml(d.detalle || "")}</span></li>`).join("")}</ul>`;

      // Sin cobertura suficiente: en vez de un número inventado, se dice qué falta
      // y de quién es el dato (el motor lo devuelve en `falta`).
      if (compat.porcentaje === null) {
        const faltaTuyo = compat.dimensiones.some(d => d.estado === 'sin_datos' && d.falta === ladoViewer);
        const msgTuyo = ladoViewer === 'clinica'
          ? `Responde el test de compatibilidad de tu perfil y te diremos cuánto encajáis con ${contraparte}.`
          : "Completa tu solicitud (salario y jornada que buscas), tu calendario, tus certificaciones y el test de compatibilidad de tu perfil, y te diremos cuánto encajas con esta clínica.";
        const msgOtro = ladoViewer === 'clinica'
          ? "Este dentista aún no ha respondido el test de compatibilidad de su perfil."
          : "Esta clínica aún no ha detallado lo suficiente su oferta para calcular tu compatibilidad.";
        return `
          <section class="ficha-bloque compat">
            <h4>${ico('puzzle-piece')} Compatibilidad: faltan datos</h4>
            <p class="ayuda">${faltaTuyo ? msgTuyo : msgOtro}</p>
            ${filas}
          </section>`;
      }

      const pct = compat.porcentaje;
      const nivel = pct >= 80 ? "alta" : pct >= 55 ? "media" : "baja";

      // El subtítulo nombra SIEMPRE las dimensiones que de verdad han entrado en el
      // cálculo (las que no tienen dato quedan fuera): así el % nunca aparenta
      // apoyarse en más información de la que tiene.
      const evaluadas = compat.dimensiones
        .filter(d => d.estado !== 'sin_datos')
        .map(d => d.etiqueta.toLowerCase());
      const base = evaluadas.length > 1
        ? `${evaluadas.slice(0, -1).join(", ")} y ${evaluadas[evaluadas.length - 1]}`
        : evaluadas[0] || "";
      const faltan = compat.dimensiones.filter(d => d.estado === 'sin_datos').length;

      return `
        <section class="ficha-bloque compat compat-nivel-${nivel}">
          <h4>${ico('puzzle-piece')} Compatibilidad con ${contraparte}</h4>
          <div class="compat-total"><strong>${pct}%</strong><span class="compat-barra"><i style="width: ${pct}%;"></i></span></div>
          <p class="ayuda">Según ${utils.escapeHtml(base)}${faltan ? ` · faltan ${faltan} de ${compat.dimensiones.length} por responder` : ""}</p>
          ${filas}
        </section>`;
    },

    async abrirDetalle(publicacion, soloVer = false) {
      estadoApp.publicacionActual = publicacion;

      // Para que sus botones la encuentren aunque no esté en el listado (se abrió por un enlace)
      estadoApp.publicacionesVistas[publicacion.id] ||= publicacion;

      // Registrar vista si quien mira no es el dueño
      if (publicacion.usuario_id !== estadoApp.usuario?.id) {
        utils.request(`/publicaciones/${publicacion.id}/vista`, { method: 'POST' })
          .catch(err => console.error("Error al registrar vista:", err));
      }

      // Cargar especialidades de la publicación
      let especialidades = [];
      try {
        const data = await utils.request(`/publicaciones/${publicacion.id}/especialidades`, { method: 'GET' });
        if (data && data.especialidades && data.especialidades.length > 0) {
          especialidades = data.especialidades.map(e => e.nombre);
        }
      } catch (error) {
        console.error("Error al cargar especialidades:", error);
      }

      // Equipamiento (solo relevante en ofertas y suplencias)
      let equipamiento = [];
      if (publicacion.tipo === 'oferta' || publicacion.tipo === 'suplencia') {
        try {
          const data = await utils.request(`/publicaciones/${publicacion.id}/equipamiento`, { method: 'GET' });
          if (data && data.equipamiento && data.equipamiento.length > 0) {
            equipamiento = data.equipamiento;
          }
        } catch (error) {
          console.error("Error al cargar equipamiento:", error);
        }
      }

      // Días concretos de la suplencia (los trae el detalle /publicaciones/:id)
      let diasSuplencia = [];
      if (publicacion.tipo === 'suplencia') {
        try {
          const det = await utils.request(`/publicaciones/${publicacion.id}`);
          diasSuplencia = det.dias || [];
        } catch (error) { /* sin días */ }
      }

      // Días de la semana (con turno) de la colaboración
      let diasSemanaColab = [];
      if (publicacion.tipo === 'colaboracion') {
        try {
          const det = await utils.request(`/publicaciones/${publicacion.id}`);
          diasSemanaColab = det.diasSemana || [];
        } catch (error) { /* sin días */ }
      }

      // Compatibilidad, en los dos sentidos: un dentista mirando una oferta/suplencia
      // ajena («…con esta clínica»), o una clínica mirando la solicitud de un dentista
      // («…con este dentista»). Si el backend no puede dar un porcentaje honesto, la
      // tarjeta lo dice y pide el dato que falta en vez de inventarse un número.
      let compatibilidadHtml = "";
      const tipoViewer = estadoApp.usuario?.tipo;
      const esAjena = publicacion.usuario_id !== estadoApp.usuario?.id;
      const dentistaVeOferta = tipoViewer === 'dentista' && (publicacion.tipo === 'oferta' || publicacion.tipo === 'suplencia');
      const clinicaVeSolicitud = tipoViewer === 'clinica' && publicacion.tipo === 'solicitud';
      if (esAjena && (dentistaVeOferta || clinicaVeSolicitud)) {
        try {
          const compat = await utils.request(`/publicaciones/${publicacion.id}/compatibilidad`);
          const opts = clinicaVeSolicitud
            ? { contraparte: "este dentista", ladoViewer: "clinica" }
            : { contraparte: "esta clínica", ladoViewer: "dentista" };
          compatibilidadHtml = app.modal.renderCompatibilidad(compat, opts);
        } catch (error) {
          console.error("Error al calcular la compatibilidad:", error);
        }
      }

      const esPropio = publicacion.usuario_id === estadoApp.usuario?.id;
      const pub = publicacion;
      const lugar = utils.ciudadConProvincia(pub.ciudad, pub.provincia);
      const autor = pub.usuario_nombre || (pub.usuario_tipo === "clinica" ? "Clínica" : "Dentista");
      const dato = (icono, nombre, valor) => valor ? `<div><dt>${ico(icono)} ${nombre}</dt><dd>${valor}</dd></div>` : "";
      const bloque = (icono, titulo, contenido) => contenido ? `<section class="ficha-bloque"><h4>${ico(icono)} ${titulo}</h4>${contenido}</section>` : "";
      const chips = textos => textos.length ? `<div class="chips">${textos.map(x => `<span class="chip">${utils.escapeHtml(x)}</span>`).join("")}</div>` : "";
      const esc = x => x ? utils.escapeHtml(x) : "";

      const dias = pub.tipo === "suplencia"
        ? (diasSuplencia.length ? diasSuplencia : [...new Set([pub.fecha_desde, pub.fecha_hasta].filter(Boolean))]).map(d => utils.formatearDia(d))
        : diasSemanaColab.map(d => utils.formatearDiaSemana(d));
      const contacto = [
        pub.nombre_contacto && `${ico('user-circle')} ${esc(pub.nombre_contacto)}`,
        pub.email_contacto && `${ico('envelope-simple')} <a href="mailto:${esc(pub.email_contacto)}">${esc(pub.email_contacto)}</a>`,
        pub.telefono_contacto && `${ico('phone')} <a href="tel:${esc(pub.telefono_contacto)}">${esc(pub.telefono_contacto)}</a>`
      ].filter(Boolean);

      // Primero la oferta; la compatibilidad, que la explica, después
      let html = `
        <div class="ficha type-${pub.tipo}">
          <div class="tarjeta-cabecera ficha-cabecera">
            ${utils.avatarTarjetaHtml(pub.usuario_foto_id, pub.usuario_tipo)}
            <div>
              <h3>${esc(utils.tituloPublicacion(especialidades))}</h3>
              <p class="tarjeta-lugar">${esc(autor)} · ${esc(lugar)}</p>
            </div>
            ${pub.tipo === "suplencia" && pub.urgente ? `<span class="card-type tipo-urgente">Urgente</span>` : ""}
          </div>
          <dl class="datos">
            ${dato("clipboard-text", "Contrato", esc(pub.contrato))}
            ${dato("clock", "Jornada", esc(pub.jornada))}
            ${pub.retribucion_tipo === "porcentaje" && pub.retribucion_porcentaje
              ? dato("currency-eur", "Retribución", `${pub.retribucion_porcentaje}% de facturación`)
              : dato("currency-eur", "Salario", esc(pub.salario))}
            ${dato("graduation-cap", "Experiencia", pub.experiencia_minima != null ? `${pub.experiencia_minima} años` : "")}
            ${dato("calendar-dots", "Publicada", utils.formatearFecha(pub.creado_en))}
          </dl>
          ${bloque("calendar-dots", pub.tipo === "colaboracion" ? "Días de la semana" : "Días", chips(dias))}
          ${bloque("file-text", "Descripción", pub.descripcion ? `<p class="ficha-texto">${esc(pub.descripcion)}</p>` : "")}
          ${especialidades.length > 2 ? bloque("tooth", "Especialidades", chips(especialidades)) : ""}
          ${bloque("microscope", "Equipamiento", chips(equipamiento))}
          ${bloque("user-circle", "Contacto", contacto.length ? `<ul class="ficha-contacto">${contacto.map(c => `<li>${c}</li>`).join("")}</ul>` : "")}
          ${compatibilidadHtml}
        </div>`;

      // Abajo, siempre a la vista, lo que se puede hacer con ella: los botones de su tarjeta
      let acciones = "";
      const cerrar = `<button data-tooltip="Cerrar" class="btn-outline" onclick="app.modal.cerrarDetalle()">Cerrar</button>`;
      if (soloVer) {
        acciones = cerrar; // vista previa de solo lectura (la usa "Copiar Enlace")
      } else if (esPropio) {
        acciones = `${cerrar}<button data-tooltip="Editar esta ${utils.nombrePropias()}" class="btn-primary" onclick="app.modal.activarEdicionConManejo()">Editar</button>`;
      } else if (estadoApp.usuario && pub.usuario_id) {
        const mias = await utils.requestOpcional("/candidaturas/mis-postulaciones");
        acciones = app.publicaciones._accionesAjenas(pub, {
          colabDeClinicaCard: pub.tipo === "colaboracion" && pub.usuario_tipo === "clinica",
          postulada: (mias?.candidaturas || []).find(c => c.publicacion_id === pub.id)
        });
      }
      if (acciones) html += `<div class="modal-acciones">${acciones}</div>`;

      document.getElementById("detalleBody").innerHTML = html;
      document.getElementById("detalleTitle").innerHTML = utils.etiquetaTipoPublicacion(publicacion);
      this.mostrarDetalle();
    },

    // Abre la ventana de la ficha, siempre desde arriba (la anterior pudo quedar a medias)
    mostrarDetalle(encima = false) {
      const modal = document.getElementById("modalDetalle");
      modal.classList.toggle("modal-encima", !!encima);
      modal.classList.add("active");
      modal.querySelector(".modal-content").scrollTop = 0;
    },

    activarEdicionConManejo() {
      this.activarEdicion().catch(error => {
        console.error("Error al activar edición:", error);
        utils.mostrarAlerta("Error al cargar formulario de edición", "error");
      });
    },

    async activarEdicion() {
      const pub = estadoApp.publicacionActual;

      // Obtener especialidades actuales
      let especialidadesActuales = [];
      try {
        const data = await utils.request(`/publicaciones/${pub.id}/especialidades`, { method: 'GET' });
        if (data && data.especialidades) {
          especialidadesActuales = data.especialidades.map(e => e.id);
        }
      } catch (error) {
        console.error("Error al cargar especialidades:", error);
      }

      // Preguntas de criba actuales (JSON) para prerrellenar el formulario
      let preguntasActuales = [];
      try {
        preguntasActuales = pub.preguntas ? (typeof pub.preguntas === 'string' ? JSON.parse(pub.preguntas) : pub.preguntas) : [];
      } catch (e) { preguntasActuales = []; }

      // Días actuales de la suplencia, para prerrellenar el calendario de edición
      let diasActuales = [];
      if (pub.tipo === 'suplencia') {
        try {
          const det = await utils.request(`/publicaciones/${pub.id}`);
          diasActuales = det.dias || [];
        } catch (e) { diasActuales = []; }
      }

      // Días de la semana actuales de la colaboración, para prerrellenar su selector
      let diasSemanaActuales = [];
      if (pub.tipo === 'colaboracion') {
        try {
          const det = await utils.request(`/publicaciones/${pub.id}`);
          diasSemanaActuales = det.diasSemana || [];
        } catch (e) { diasSemanaActuales = []; }
      }

      // Las preguntas de criba solo las tiene quien publica con sede/equipo (oferta,
      // suplencia, o una colaboración publicada por una clínica); editando siempre eres
      // el dueño, así que basta con tu propio rol para saberlo.
      const tieneCriba = pub.tipo !== 'solicitud' && !(pub.tipo === 'colaboracion' && estadoApp.tipoUsuario === 'dentista');

      let html = `
        <form id="formEdicion" class="campos" onsubmit="event.preventDefault(); app.modal.guardarEdicion();">
          <div class="form-group">
            <label for="editDescripcion">Descripción *</label>
            <textarea id="editDescripcion" required>${utils.escapeHtml(pub.descripcion)}</textarea>
          </div>
          ${tieneCriba ? `
          <div class="form-group">
            <label>Preguntas de criba <span class="opcional">(opcional, máx. 3)</span></label>
            <small class="antes">El candidato deberá responderlas al postularse.</small>
            ${[0, 1, 2].map(i => `<input class="editPregunta" type="text" maxlength="200" value="${utils.escapeHtml(preguntasActuales[i] || '')}" placeholder="Pregunta ${i + 1}" style="margin-bottom:0.4rem;">`).join('')}
          </div>` : ''}
          <div class="form-group">
            <label for="editCiudad">Ciudad *</label>
            <input id="editCiudad" type="text" autocomplete="off" value="${utils.escapeHtml(pub.ciudad)}" required>
            <input id="editProvincia" type="hidden" value="${utils.escapeHtml(pub.provincia || '')}">
          </div>
          <div class="form-group">
            <label>Especialidades</label>
            <label class="casilla">
              <input type="checkbox" id="editMarcarTodas" onchange="app.modal.marcarTodasEspecialidadesEdicion()">
              <strong>Marcar todas</strong>
            </label>
            <div id="editEspecialidadesContainer" class="opciones">
              ${estadoApp.especialidades.map(e => `
                <label>
                  <input type="checkbox" class="editEspecialidadCheck" value="${e.id}" ${especialidadesActuales.includes(e.id) ? 'checked' : ''}>
                  <span>${e.nombre}</span>
                </label>
              `).join('')}
            </div>
          </div>
          <div class="form-group medio">
            <label for="editContrato">Contrato</label>
            <select id="editContrato">
              <option value="">Seleccionar...</option>
              <option value="Indefinido" ${pub.contrato === 'Indefinido' ? 'selected' : ''}>Indefinido</option>
              <option value="Temporal" ${pub.contrato === 'Temporal' ? 'selected' : ''}>Temporal</option>
              <option value="Autónomo" ${pub.contrato === 'Autónomo' ? 'selected' : ''}>Autónomo</option>
              <option value="Prácticas" ${pub.contrato === 'Prácticas' ? 'selected' : ''}>Prácticas</option>
            </select>
          </div>
          <div class="form-group medio">
            <label for="editJornada">Jornada</label>
            <select id="editJornada">
              <option value="">Seleccionar...</option>
              <option value="Completa" ${pub.jornada === 'Completa' ? 'selected' : ''}>Completa</option>
              <option value="Parcial" ${pub.jornada === 'Parcial' ? 'selected' : ''}>Parcial</option>
              <option value="Flexible" ${pub.jornada === 'Flexible' ? 'selected' : ''}>Flexible</option>
            </select>
          </div>
          ${pub.tipo === 'suplencia' ? `
          <div class="form-group">
            <label>Días de la suplencia *</label>
            <div style="display: flex; gap: 0.5rem; align-items: flex-end; flex-wrap: wrap; margin-bottom: 0.7rem;">
              <div class="form-group" style="margin: 0;">
                <label style="font-size: max(var(--letra-xs), 0.8rem);">Añadir rango: desde</label>
                <input id="editRangoDesde" type="date">
              </div>
              <div class="form-group" style="margin: 0;">
                <label style="font-size: max(var(--letra-xs), 0.8rem);">hasta</label>
                <input id="editRangoHasta" type="date">
              </div>
              <button data-tooltip="Añadir el rango de fechas seleccionado al calendario" type="button" class="btn-outline btn-small" onclick="app.publicaciones.anadirRangoCalendario('editSuplenciaCalendario','editRangoDesde','editRangoHasta')" style="margin-bottom: 0.15rem;">+ Añadir</button>
            </div>
            <div id="editSuplenciaCalendario"></div>
          </div>` : ''}
          ${pub.tipo === 'colaboracion' ? `
          <div class="form-group">
            <label>Días de la semana *</label>
            <div id="editColaboracionDiasSemana"></div>
          </div>` : ''}
          <div class="form-group medio">
            <label for="editSalario">Salario</label>
            <input id="editSalario" type="text" value="${utils.escapeHtml(pub.salario || '')}">
          </div>
          <div class="form-group medio">
            <label for="editExperiencia">Años de experiencia</label>
            <input id="editExperiencia" type="number" min="0" value="${pub.experiencia_minima ?? ''}">
          </div>
          <div class="form-group medio">
            <label for="editNombreContacto">Nombre de contacto *</label>
            <input id="editNombreContacto" type="text" value="${utils.escapeHtml(pub.nombre_contacto)}" required>
          </div>
          <div class="form-group medio">
            <label for="editEmailContacto">Email de contacto *</label>
            <input id="editEmailContacto" type="email" value="${utils.escapeHtml(pub.email_contacto)}" required>
          </div>
          <div class="form-group medio">
            <label for="editTelefonoContacto">Teléfono de contacto</label>
            <input id="editTelefonoContacto" type="text" value="${utils.escapeHtml(pub.telefono_contacto || '')}">
          </div>
          <div class="modal-acciones">
            <button data-tooltip="Cancelar y cerrar sin guardar" type="button" class="btn-outline" onclick="app.modal.cerrarTodosModales()">Cancelar</button>
            <button data-tooltip="Guardar los cambios de la ${utils.nombrePropias()}" type="submit" class="btn-primary">Guardar</button>
          </div>
        </form>
      `;

      document.getElementById("detalleBody").innerHTML = html;
      document.getElementById("detalleTitle").textContent = `Editar ${utils.nombrePropias()}`;
      app.ciudades.montar(document.getElementById("editCiudad"), document.getElementById("editProvincia"));

      if (pub.tipo === 'suplencia') {
        app.calendario.crear("editSuplenciaCalendario", { seleccion: diasActuales });
      }
      if (pub.tipo === 'colaboracion') {
        app.diasSemana.crear("editColaboracionDiasSemana", { seleccion: diasSemanaActuales });
      }
    },

    marcarTodasEspecialidadesEdicion() {
      const checkAll = document.getElementById("editMarcarTodas").checked;
      document.querySelectorAll(".editEspecialidadCheck").forEach(cb => cb.checked = checkAll);
    },

    async guardarEdicion() {
      try {
        const pub = estadoApp.publicacionActual;
        const especialidades = Array.from(document.querySelectorAll(".editEspecialidadCheck:checked")).map(cb => parseInt(cb.value));
        const ciudad = document.getElementById("editCiudad").value.trim();
        const municipio = app.ciudades.resolver(ciudad, document.getElementById("editProvincia").value);
        // La que ya tenía vale aunque no esté en la lista (publicaciones antiguas)
        if (!municipio && ciudad !== pub.ciudad) {
          utils.mostrarAlerta(app.ciudades.NO_ESTA, "error");
          return;
        }

        const data = {
          descripcion: document.getElementById("editDescripcion").value,
          ciudad: municipio ? municipio.m : ciudad,
          ...(municipio && { provincia: municipio.p }),
          especialidades: especialidades,
          contrato: document.getElementById("editContrato").value || null,
          jornada: document.getElementById("editJornada").value || null,
          salario: document.getElementById("editSalario").value || null,
          experiencia: document.getElementById("editExperiencia").value || null,
          nombre_contacto: document.getElementById("editNombreContacto").value,
          email_contacto: document.getElementById("editEmailContacto").value,
          telefono_contacto: document.getElementById("editTelefonoContacto").value || null
        };

        // Preguntas de criba (solo se envían si el formulario las incluye, es decir, no en solicitudes)
        const camposPregunta = document.querySelectorAll(".editPregunta");
        if (camposPregunta.length > 0) {
          data.preguntas = Array.from(camposPregunta).map(i => i.value.trim()).filter(v => v);
        }

        // Días de la suplencia (solo si es una suplencia y el calendario existe)
        if (pub.tipo === 'suplencia') {
          const dias = app.calendario.obtener("editSuplenciaCalendario");
          if (dias.length === 0) {
            utils.mostrarAlerta("Marca en el calendario al menos un día para la suplencia", "error");
            return;
          }
          data.dias = dias;
        }

        // Días de la semana de la colaboración
        if (pub.tipo === 'colaboracion') {
          const diasSemana = app.diasSemana.obtener("editColaboracionDiasSemana");
          if (diasSemana.length === 0) {
            utils.mostrarAlerta("Marca al menos un día de la semana para la colaboración", "error");
            return;
          }
          data.diasSemana = diasSemana;
        }

        await utils.request(`/publicaciones/${pub.id}`, {
          method: 'PUT',
          body: JSON.stringify(data),
          headers: { 'Content-Type': 'application/json' }
        });

        utils.mostrarAlerta(`${utils.capitalizar(utils.nombrePropias())} actualizada`, "success");
        app.modal.cerrarDetalle();
        app.publicaciones.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    cerrarDetalle() {
      // Si el detalle se abrió por encima de otro modal (p. ej. el perfil o el Book de
      // un candidato sobre la lista de candidatos), se cierra solo él y se vuelve a lo
      // que había debajo, en vez de cerrarlo todo.
      const detalle = document.getElementById("modalDetalle");
      if (detalle && detalle.classList.contains("modal-encima")) {
        detalle.classList.remove("modal-encima", "active");
        return;
      }
      this.cerrarTodosModales();
    },

    // `centro` es la sede a la que va destinada la publicación: es lo que identifica de
    // un vistazo a qué se han postulado estos dentistas.
    abrirCandidatos(publicacionId, centro) {
      document.getElementById("modalCandidatos").classList.add("active");
      const titulo = document.querySelector("#modalCandidatos .modal-header h2");
      if (titulo) {
        titulo.textContent = centro || "Dentistas";
      }
      app.candidaturas.cargarCandidatos(publicacionId);
    },

    cerrarCandidatos() {
      document.getElementById("modalCandidatos").classList.remove("active");
    },

    // Preguntas de criba (killer questions) de la oferta a la que se postula el
    // candidato. Se leen de estadoApp.publicacionActual.preguntas (JSON) y se
    // pintan como campos obligatorios encima del mensaje.
    renderPreguntasCriba() {
      const cont = document.getElementById("postulacionPreguntas");
      if (!cont) return;
      let preguntas = [];
      try {
        const raw = estadoApp.publicacionActual && estadoApp.publicacionActual.preguntas;
        preguntas = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : [];
      } catch (e) { preguntas = []; }

      if (!Array.isArray(preguntas) || preguntas.length === 0) {
        cont.innerHTML = "";
        return;
      }
      cont.innerHTML = `
        <div style="background:var(--primary-50);border:1px solid var(--primary-200);border-radius:8px;padding:1rem;margin-bottom:1rem;">
          <p style="margin:0 0 0.75rem 0;font-weight:600;color:var(--primary-dark);font-size:max(var(--letra-s), 0.9rem);">${ico('clipboard-text')} La clínica quiere que respondas${preguntas.length === 1 ? " a esta pregunta" : " a estas preguntas"}:</p>
          ${preguntas.map((p, i) => `
            <div class="form-group" style="margin-bottom:0.75rem;">
              <label for="preguntaCriba${i}" style="font-size:max(var(--letra-s), 0.88rem);">${utils.escapeHtml(p)} <span style="color:var(--danger);">*</span></label>
              <textarea id="preguntaCriba${i}" data-pregunta-criba="${i}" required style="min-height:60px;" placeholder="Tu respuesta…"></textarea>
            </div>`).join("")}
        </div>`;
    },

    abrirPostularseModal() {
      document.getElementById("modalPostularseForm").classList.add("active");
      document.getElementById("postulacionMensaje").value = "";
      document.getElementById("postulacionError").style.display = "none";
      this.renderPreguntasCriba();
    },

    cerrarPostularseModal() {
      document.getElementById("modalPostularseForm").classList.remove("active");
    },

    cerrarInteresados() {
      this.cerrarTodosModales();
    }
  },

  // ============================================
  // Módulo: Stats
  // ============================================

  stats: {

    async mostrarListaClinicasSimple(clinicas, titulo) {
      if (clinicas.length === 0) {
        utils.mostrarAlerta(`No hay ${titulo.toLowerCase()}`, "info");
        return;
      }

      // Agrupar por publicación y obtener especialidades
      const porPublicacion = {};

      // Primero, agrupar por publicación_id para obtener especialidades
      const porPublicacionId = {};
      clinicas.forEach(c => {
        if (!porPublicacionId[c.publicacion_id]) {
          porPublicacionId[c.publicacion_id] = {
            ciudad: c.ciudad,
            clinicas: {}
          };
        }
        if (!porPublicacionId[c.publicacion_id].clinicas[c.usuario_id]) {
          porPublicacionId[c.publicacion_id].clinicas[c.usuario_id] = c;
        }
      });

      // Obtener especialidades para cada publicación
      for (const pubId of Object.keys(porPublicacionId)) {
        try {
          const data = await utils.request(`/publicaciones/${pubId}/especialidades`, { method: 'GET' });
          const especialidades = data.especialidades ? data.especialidades.map(e => e.nombre).join(", ") : 'Sin especialidades';
          const ciudad = porPublicacionId[pubId].ciudad;
          const clave = `${especialidades}-${utils.escapeHtml(ciudad)}`;

          porPublicacion[clave] = {
            especialidades: especialidades,
            ciudad: ciudad,
            clinicas: porPublicacionId[pubId].clinicas
          };
        } catch (error) {
          console.error("Error al obtener especialidades:", error);
        }
      }

      let totalClinicas = 0;
      let html = `<div class="candidatos-list">`;

      // Ordenar grupos por: ciudad → especialidad
      const publicacionesOrdenadas = utils.ordenarPorCiudadYEspecialidad(Object.values(porPublicacion));

      publicacionesOrdenadas.forEach(pub => {
        // Ordenar clínicas dentro del grupo por: ciudad → fecha → especialidad → salario
        const clinicasList = utils.ordenarPorCiudadFechaEspecialidadSalario(Object.values(pub.clinicas));
        totalClinicas += clinicasList.length;

        html += `
          <div style="background: var(--gray-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-size: 1.1rem; font-weight: 700;">
              ${ico('tooth')} ${utils.escapeHtml(pub.especialidades)} - ${ico('map-pin')} ${utils.escapeHtml(pub.ciudad)}
            </h4>
            <p style="margin: 0 0 1rem 0; color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);"><strong>Clínicas coincidentes: ${clinicasList.length}</strong></p>

            <div style="border-top: 1px solid var(--gray-200); padding-top: 1rem;">
        `;

        clinicasList.forEach(c => {
          const clinicaConEspecialidad = {...c, especialidades: pub.especialidades};
          html += `
            <div style="background: white; border-left: 3px solid var(--primary); border-radius: 6px; padding: 1rem; margin-bottom: 0.75rem; display: flex; justify-content: space-between; align-items: center;">
              <div>
                <strong style="color: var(--primary-dark); display: block; margin-bottom: 0.3rem;">${utils.escapeHtml(c.nombre)}</strong>
                ${c.email ? `<p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('envelope-simple')} ${utils.escapeHtml(c.email)}</p>` : ''}
                ${c.ciudad ? `<p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('map-pin')} ${utils.escapeHtml(c.ciudad)}</p>` : ''}
              </div>
              <button data-tooltip="Ver el detalle de esta clínica" class="btn-primary" onclick="app.stats.mostrarPerfilClinica(${JSON.stringify(clinicaConEspecialidad).replace(/"/g, '&quot;')})" style="white-space: nowrap; margin-left: 1rem;">Ver detalles</button>
            </div>
          `;
        });

        html += `
            </div>
          </div>
        `;
      });

      html += "</div>";

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `${titulo} (${totalClinicas})`;
      document.getElementById("modalInteresados").classList.add("active");
    },

    async mostrarPerfilClinica(clinica) {
      const resumenResenyas = clinica.usuario_id ? await app.resenyas.cargarResumen(clinica.usuario_id) : null;

      // Datos públicos (descripción) y fotos de la clínica
      let publico = null;
      let fotos = [];
      if (clinica.usuario_id) {
        try { publico = await utils.request(`/usuarios/${clinica.usuario_id}/publico`); } catch (e) { /* opcional */ }
        try {
          const archivos = await utils.request(`/archivos/usuario/${clinica.usuario_id}`);
          fotos = (archivos || []).filter(a => a.tipo === 'foto');
        } catch (e) { /* opcional */ }
      }
      const descripcion = (publico && publico.descripcion) || clinica.descripcion;

      let html = `
        <div style="padding: 2rem; background: var(--gray-50); border-radius: 12px;">

          ${resumenResenyas ? `<div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 0.5rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('star')} Valoraciones</h4>
            ${app.resenyas.resumenHtml(resumenResenyas, clinica.usuario_id, clinica.nombre)}
          </div>` : ''}

          ${clinica.especialidades ? `<div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('tooth')} Especialidad</h4>
            <p style="margin: 0; font-size: max(var(--letra-s), 0.95rem);">${utils.escapeHtml(clinica.especialidades)}</p>
          </div>` : ''}

          <div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('phone')} Contacto</h4>
            ${clinica.email ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('envelope-simple')} Email:</strong> ${utils.escapeHtml(clinica.email)}</p>` : ''}
            ${clinica.telefono ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('phone')} Teléfono:</strong> ${utils.escapeHtml(clinica.telefono)}</p>` : ''}
            ${clinica.movil ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('device-mobile')} Móvil:</strong> ${utils.escapeHtml(clinica.movil)}</p>` : ''}
          </div>

          <div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('map-pin')} Ubicación</h4>
            <p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('buildings')} Ciudad:</strong> ${utils.escapeHtml(clinica.ciudad)}</p>
            ${clinica.direccion ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('house')} Dirección:</strong> ${utils.escapeHtml(clinica.direccion)}</p>` : ''}
            ${clinica.codigo_postal ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('mailbox')} Código Postal:</strong> ${utils.escapeHtml(clinica.codigo_postal)}</p>` : ''}
            ${clinica.pais ? `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem);"><strong>${ico('globe')} País:</strong> ${utils.escapeHtml(clinica.pais)}</p>` : ''}
          </div>

          ${descripcion ? `<div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('clipboard-text')} Descripción</h4>
            <p style="margin: 0; font-size: max(var(--letra-s), 0.95rem); line-height: 1.6; white-space: pre-wrap;">${utils.escapeHtml(descripcion)}</p>
          </div>` : ''}

          ${fotos.length > 0 ? `<div style="background: white; border-radius: 8px; padding: 1.5rem; margin-bottom: 1rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('camera')} Fotos de la clínica</h4>
            <div class="fotos-gallery">
              ${fotos.map(f => `<div class="foto-item"><img src="${utils.urlArchivo(f.id)}" alt="Foto de la clínica" loading="lazy"></div>`).join('')}
            </div>
          </div>` : ''}

          ${clinica.web ? `<div style="background: white; border-radius: 8px; padding: 1.5rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-weight: 600; font-size: 1.1rem;">${ico('globe')} Web</h4>
            <p style="margin: 0; font-size: max(var(--letra-s), 0.95rem);"><a href="${utils.escapeHtml(clinica.web)}" target="_blank" style="color: var(--primary-lt); text-decoration: none;">${utils.escapeHtml(clinica.web)}</a></p>
          </div>` : ''}
        </div>
      `;

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = clinica.nombre;
      document.getElementById("modalInteresados").classList.add("active");
    },

    async mostrarClinicasPotenciales() {
      try {
        const clinicas = await utils.request(`/stats/clinicas-potenciales-lista/${estadoApp.usuario.id}`);
        app.stats.mostrarListaClinicasSimple(clinicas, "Clínicas Potenciales");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async mostrarMisPostulaciones() {
      try {
        const postulaciones = await utils.request(`/stats/mis-postulaciones-lista/${estadoApp.usuario.id}`);
        app.stats.mostrarListaPostulaciones(postulaciones, "Postulaciones a Clínicas");

        // Iniciar polling automático
        this.iniciarPolling('postulaciones');
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    iniciarPolling(tipo) {
      // Detener polling anterior si existe
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
      }

      // Función para hacer polling
      const hacerPolling = async () => {
        const modal = document.getElementById("modalInteresados");
        if (!modal || !modal.classList.contains("active")) {
          // Si el modal se cierra, detener polling
          if (this.pollingInterval) {
            clearInterval(this.pollingInterval);
          }
          return;
        }

        try {
          let postulaciones = [];
          if (tipo === 'postulaciones') {
            postulaciones = await utils.request(`/stats/mis-postulaciones-lista/${estadoApp.usuario.id}`);
          } else if (tipo === 'aceptadas') {
            postulaciones = await utils.request(`/stats/mis-postulaciones-aceptadas-lista/${estadoApp.usuario.id}`);
          }

          const html = await app.stats.generarHtmlPostulaciones(postulaciones);
          document.getElementById("interesadosBody").innerHTML = html;

          // Actualizar título con nuevo count
          const modal = document.getElementById("modalInteresados");
          if (modal) {
            const titulo = tipo === 'postulaciones' ? 'Postulaciones a Clínicas' : 'Postulaciones a Clínicas Aceptadas';
            modal.querySelector(".modal-header h2").textContent = `${titulo} (${postulaciones.length})`;
          }
        } catch (error) {
          console.error("Error en polling:", error);
        }
      };

      // Ejecutar inmediatamente y luego cada 3 segundos
      hacerPolling();
      this.pollingInterval = setInterval(hacerPolling, 3000);
    },

    // `opciones.soloEstado`: muestra la ficha como en "Mis Postulaciones" pero sin los
    // botones "Ver Publicación" ni "Retirar" (se usa desde "Postulada. Ver estado").
    async generarHtmlPostulaciones(postulaciones, opciones = {}) {
      if (postulaciones.length === 0) {
        return utils.vacioHtml("clipboard-text", "No hay postulaciones");
      }

      // Obtener especialidades reales de cada publicación (guardadas en tabla de unión)
      const especialidadesPorPublicacion = {};
      const publicacionIds = [...new Set(postulaciones.map(p => p.publicacion_id))];
      await Promise.all(publicacionIds.map(async (pubId) => {
        try {
          const data = await utils.request(`/publicaciones/${pubId}/especialidades`, { method: 'GET' });
          especialidadesPorPublicacion[pubId] = data.especialidades && data.especialidades.length > 0
            ? data.especialidades.map(e => e.nombre).join(", ")
            : 'Sin especialidad';
        } catch (error) {
          especialidadesPorPublicacion[pubId] = 'Sin especialidad';
        }
      }));

      // Ordenar por: ciudad → fecha → especialidad → salario
      const ordenadas = utils.ordenarPorCiudadFechaEspecialidadSalario(postulaciones);

      let html = `<div class="candidatos-list">`;
      ordenadas.forEach(post => {
        // Cerrada porque la plaza se cubrió: no es un rechazo, se dice tal cual
        const porCubierta = post.cubierta_en && post.estado === "rechazada";
        const estadoColor = porCubierta ? "var(--gray-500)" : utils.colorEstado(post.estado);
        const tituloPublicacion = post.ciudad || utils.capitalizar(utils.nombreAjenas());
        const especialidad = especialidadesPorPublicacion[post.publicacion_id] || 'Sin especialidad';
        const fecha = utils.formatearFecha(post.creado_en);
        const postConEspecialidad = {...post, especialidad_nombre: especialidad};
        html += `
          <div style="background: white; border: 2px solid ${estadoColor}; border-radius: 12px; padding: 1.5rem; margin-bottom: 1.5rem; box-shadow: 0 2px 4px rgba(0,0,0,0.05);">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 1rem;">
              <div>
                <h4 style="margin: 0 0 0.3rem 0; color: var(--primary-dark); font-size: 1.2rem; font-weight: 700;">${utils.escapeHtml(tituloPublicacion)}</h4>
                ${post.empresa_nombre ? `<p style="margin: 0; color: var(--gray-500); font-size: max(var(--letra-s), 0.95rem);">${ico('buildings')} ${utils.escapeHtml(post.empresa_nombre)}</p>` : ''}
              </div>
              <span style="background: ${estadoColor}; color: white; padding: 0.5rem 1rem; border-radius: 6px; font-size: max(var(--letra-xs), 0.85rem); font-weight: 600; text-transform: capitalize; white-space: nowrap;">${porCubierta ? "Plaza cubierta" : utils.textoEstado(post.estado)}</span>
            </div>
            ${utils.lineaTiempoCandidatura(post.estado, post.actualizado_en)}
            ${post.cubierta_en ? `<p class="kanban-tarjeta-cubierta">${post.estado === "aceptada" ? `${ico('confetti')} Te eligieron para esta plaza` : `${ico('check-circle')} Plaza cubierta: ya no está abierta`}</p>` : ""}
            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; margin: 1rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">
              <p style="margin: 0;"><strong>${ico('map-pin')} Ciudad:</strong> ${utils.escapeHtml(post.ciudad)}</p>
              <p style="margin: 0;"><strong>${ico('calendar-dots')} Fecha:</strong> ${fecha}</p>
              <p style="margin: 0;"><strong>${ico('tooth')} Especialidad:</strong> ${especialidad}</p>
              ${post.salario ? `<p style="margin: 0;"><strong>${ico('currency-eur')} Salario:</strong> ${utils.escapeHtml(post.salario)}</p>` : ''}
              ${post.contrato ? `<p style="margin: 0;"><strong>${ico('clipboard-text')} Contrato:</strong> ${utils.escapeHtml(post.contrato)}</p>` : ''}
              ${post.jornada ? `<p style="margin: 0;"><strong>${ico('clock')} Jornada:</strong> ${utils.escapeHtml(post.jornada)}</p>` : ''}
            </div>
            <div style="border-top: 1px solid var(--gray-200); padding-top: 1rem; margin-top: 1rem;">
              <p style="margin: 0; color: var(--gray-500); white-space: pre-wrap; line-height: 1.6; font-size: max(var(--letra-s), 0.9rem);">${utils.escapeHtml(post.descripcion || 'Sin descripción')}</p>
            </div>
            ${post.mensaje ? `<div style="margin-top: 1rem; padding: 1rem; background: var(--primary-50); border-radius: 8px; border-left: 4px solid var(--primary-lt);">
              <p style="margin: 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--primary-dark); font-weight: 600;">${ico('chat-circle-dots')} Tu mensaje:</p>
              <p style="margin: 0.5rem 0 0 0; font-size: max(var(--letra-s), 0.9rem); color: var(--primary-dark); white-space: pre-wrap;">${utils.escapeHtml(post.mensaje)}</p>
            </div>` : ''}
            ${(() => {
              const botones = [];
              if (!opciones.soloEstado && !post.cubierta_en) botones.push(`<button data-tooltip="Ver la ${utils.nombreAlVer(post.publicacion_tipo, (estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica"))} a la que te postulaste" class="btn-primary" onclick="app.stats.abrirPublicacionDePostulacion(${post.publicacion_id})" style="flex: 1; background: var(--primary-lt); color: white; border: none; padding: 0.75rem 1.5rem; border-radius: 6px; cursor: pointer; font-size: max(var(--letra-s), 0.9rem); font-weight: 600;">Ver ${utils.nombreAlVer(post.publicacion_tipo, (estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica"))}</button>`);
              if (post.estado === 'aceptada') botones.push(`<button data-tooltip="Dejar una valoración" onclick="app.resenyas.abrirFormulario(${post.id}, '${utils.argJs(post.empresa_nombre || 'la otra parte')}')" style="flex: 1; background: var(--warning); color: var(--dark); border: none; padding: 0.75rem 1.5rem; border-radius: 6px; cursor: pointer; font-size: max(var(--letra-s), 0.9rem); font-weight: 600;">${ico('star')} Valorar</button>`);
              if (!opciones.soloEstado) botones.push(`<button data-tooltip="Retirar esta postulación" onclick="app.candidaturas.retirarPostulacion(${post.id})" style="flex: 1; background: var(--danger); color: white; border: none; padding: 0.75rem 1.5rem; border-radius: 6px; cursor: pointer; font-size: max(var(--letra-s), 0.9rem); font-weight: 600;">${ico('trash')} Retirar</button>`);
              return botones.length ? `<div style="display: flex; gap: 0.75rem; margin-top: 1.5rem;">${botones.join("")}</div>` : "";
            })()}
          </div>
        `;
      });
      html += "</div>";
      return html;
    },

    // "Postulada. Ver estado": muestra el estado de mi postulación a esa publicación,
    // igual que en "Mis Postulaciones a Dentistas" pero sin "Ver Publicación" ni "Retirar".
    async mostrarEstadoMiPostulacion(publicacionId) {
      try {
        const data = await utils.request("/candidaturas/mis-postulaciones");
        const post = (data.candidaturas || []).find(p => p.publicacion_id === publicacionId);
        if (!post) {
          utils.mostrarAlerta("No se ha encontrado tu postulación", "error");
          return;
        }
        const html = await this.generarHtmlPostulaciones([post], { soloEstado: true });
        document.getElementById("interesadosBody").innerHTML = html;
        document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = "Estado de tu postulación";
        document.getElementById("modalInteresados").classList.add("active");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // "Ver Publicación" desde una postulación: abre exactamente la misma ficha que en
    // "Publicaciones de dentistas". Antes se detiene el refresco automático de la
    // lista, que si no seguiría repintándola por detrás del detalle.
    async abrirPublicacionDePostulacion(publicacionId) {
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
        this.pollingInterval = null;
      }
      try {
        await app.rutas.abrirPublicacion(publicacionId);
      } catch (error) {
        console.error("Error al abrir la publicación:", error);
        utils.mostrarAlerta(`No se ha podido abrir la ${utils.nombreAjenas()}`, "error");
      }
    },

    async mostrarListaPostulaciones(postulaciones, titulo) {
      if (postulaciones.length === 0) {
        utils.mostrarAlerta(`No hay ${titulo.toLowerCase()}`, "info");
        return;
      }

      const html = await this.generarHtmlPostulaciones(postulaciones);
      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `${titulo} (${postulaciones.length})`;
      document.getElementById("modalInteresados").classList.add("active");
    },

    async mostrarMisPostulacionesDentistas() {
      try {
        const data = await utils.request("/candidaturas/mis-postulaciones");
        const misPostulaciones = data.candidaturas || [];

        // Filtrar solo postulaciones a solicitudes de dentistas
        const postulacionesDentistas = misPostulaciones.filter(p => p.publicacion_tipo === 'solicitud');

        app.stats.mostrarListaPostulaciones(postulacionesDentistas, "Mis Postulaciones a Dentistas");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async mostrarPosiblesCandidatos() {
      try {
        const candidatos = await utils.request(`/stats/posibles-candidatos-lista/${estadoApp.usuario.id}`);
        app.stats.mostrarListaCandidatosSimple(candidatos, "Dentistas Potenciales");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async mostrarCandidatosInteresados() {
      try {
        const candidatos = await utils.request(`/stats/candidatos-interesados-lista/${estadoApp.usuario.id}`);
        app.stats.mostrarListaCandidatos(candidatos, "Postulaciones Recibidas");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async mostrarPostulacionesRecibidas() {
      try {
        const postulaciones = await utils.request(`/stats/postulaciones-recibidas-dentista-lista/${estadoApp.usuario.id}`);
        app.stats.mostrarListaPostulacionesRecibidas(postulaciones, "Postulaciones Recibidas");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async mostrarEstadisticasPublicacion(publicacionId, titulo) {
      try {
        const stats = await utils.request(`/publicaciones/${publicacionId}/estadisticas`);
        const p = stats.postulantes;

        const tiempoMedio = stats.tiempo_medio_respuesta_dias !== null
          ? (stats.tiempo_medio_respuesta_dias < 1
              ? "menos de 1 día"
              : `${stats.tiempo_medio_respuesta_dias} días`)
          : "—";

        const html = `
          <div style="padding: 1rem;">
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 1rem; margin-bottom: 1.5rem;">
              <div class="pub-stat-card">
                <span style="font-size: 1.6rem;">${ico('eye')}</span>
                <h3 style="margin: 0.3rem 0; font-size: 1.8rem; color: var(--primary-dark);">${stats.vistas}</h3>
                <p style="margin: 0; color: var(--gray-500); font-size: max(var(--letra-xs), 0.85rem);">Vistas</p>
              </div>
              <div class="pub-stat-card">
                <span style="font-size: 1.6rem;">${ico('envelope-simple')}</span>
                <h3 style="margin: 0.3rem 0; font-size: 1.8rem; color: var(--primary-dark);">${p.total}</h3>
                <p style="margin: 0; color: var(--gray-500); font-size: max(var(--letra-xs), 0.85rem);">Postulantes</p>
              </div>
              <div class="pub-stat-card">
                <span style="font-size: 1.6rem;">${ico('clock')}</span>
                <h3 style="margin: 0.3rem 0; font-size: 1.4rem; color: var(--primary-dark);">${tiempoMedio}</h3>
                <p style="margin: 0; color: var(--gray-500); font-size: max(var(--letra-xs), 0.85rem);">Tiempo medio de respuesta</p>
              </div>
            </div>

            <h4 style="color: var(--primary-dark); margin: 0 0 0.75rem 0;">Postulantes por estado</h4>
            <div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">
              <span class="pub-stat-chip" style="background: var(--warning-fondo); color: var(--warning-tinta);">${ico('hourglass-medium')} Pendientes: ${p.pendientes}</span>
              <span class="pub-stat-chip" style="background: var(--success-fondo); color: var(--success-tinta);">${ico('check-circle')} Aceptadas: ${p.aceptadas}</span>
              <span class="pub-stat-chip" style="background: var(--danger-fondo); color: var(--danger-tinta);">${ico('x-circle')} Rechazadas: ${p.rechazadas}</span>
              <span class="pub-stat-chip" style="background: var(--gray-100); color: var(--gray-600);">Retiradas: ${p.retiradas}</span>
              ${p.sin_respuesta ? `<span class="pub-stat-chip" style="background: var(--gray-100); color: var(--gray-600);" title="Se cerraron solas tras 30 días sin respuesta">${ico('hourglass-medium')} Sin respuesta: ${p.sin_respuesta}</span>` : ""}
            </div>

            ${p.total === 0 ? `<p style="color: var(--gray-500); margin-top: 1.5rem; text-align: center;">Todavía nadie se ha postulado a esta ${utils.nombrePropias()}.</p>` : ''}
          </div>
        `;

        document.getElementById("interesadosBody").innerHTML = html;
        utils.ponerTexto(document.getElementById("modalInteresados").querySelector(".modal-header h2"), `[[chart-bar]] ${titulo}`);
        document.getElementById("modalInteresados").classList.add("active");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async cambiarEstadoCandidatura(candidaturaId, nuevoEstado) {
      try {
        await utils.request(`/candidaturas/${candidaturaId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ estado: nuevoEstado })
        });
        utils.mostrarAlerta("Estado actualizado correctamente", "success");

        // Recargar stats del banner
        await app.ui.actualizarStats();

        // Volver a pintar la lista abierta, sin cerrarla: la de postulaciones recibidas,
        // que es la única con selector de estado (la clínica la ve como "Candidatos")
        if (document.getElementById("modalInteresados")?.classList.contains("active")) {
          if (estadoApp.tipoUsuario === 'clinica') await app.stats.mostrarCandidatosInteresados();
          else await app.stats.mostrarPostulacionesRecibidas();
        }
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },


    async mostrarListaPostulacionesRecibidas(postulaciones, titulo) {
      if (postulaciones.length === 0) {
        utils.mostrarAlerta(`No hay ${titulo.toLowerCase()}`, "info");
        return;
      }

      // Agrupar por publicación
      const porPublicacion = {};
      const porPublicacionId = {};

      postulaciones.forEach(p => {
        if (!porPublicacionId[p.publicacion_id]) {
          porPublicacionId[p.publicacion_id] = {
            ciudad: p.solicitud_ciudad,
            especialidad_id: p.especialidad_id,
            postulaciones: []
          };
        }
        porPublicacionId[p.publicacion_id].postulaciones.push(p);
      });

      // Obtener especialidades para cada publicación
      for (const pubId of Object.keys(porPublicacionId)) {
        try {
          const data = await utils.request(`/publicaciones/${pubId}/especialidades`, { method: 'GET' });
          const especialidades = data.especialidades ? data.especialidades.map(e => e.nombre).join(", ") : 'Sin especialidades';
          const ciudad = porPublicacionId[pubId].ciudad;
          const clave = `${especialidades}-${utils.escapeHtml(ciudad)}`;

          porPublicacion[clave] = {
            especialidades: especialidades,
            ciudad: ciudad,
            postulaciones: porPublicacionId[pubId].postulaciones
          };
        } catch (error) {
          console.error("Error al obtener especialidades:", error);
        }
      }

      let totalPostulaciones = 0;
      let html = `<div class="candidatos-list">`;

      // Ordenar grupos por: ciudad → especialidad
      const publicacionesOrdenadas = utils.ordenarPorCiudadYEspecialidad(Object.values(porPublicacion));

      publicacionesOrdenadas.forEach(pub => {
        // Ordenar postulaciones dentro del grupo por: ciudad → fecha → especialidad → salario
        const postulacionesOrdenadas = pub.postulaciones.sort((a, b) => {
          const ciudadA = (a.ciudad || '').toLowerCase();
          const ciudadB = (b.ciudad || '').toLowerCase();
          if (ciudadA !== ciudadB) {
            return ciudadA.localeCompare(ciudadB);
          }
          const fechaA = new Date(a.creado_en || 0);
          const fechaB = new Date(b.creado_en || 0);
          if (fechaA.getTime() !== fechaB.getTime()) {
            return fechaB - fechaA;
          }
          const espA = (a.especialidad_id || 0);
          const espB = (b.especialidad_id || 0);
          if (espA !== espB) {
            return espA - espB;
          }
          const salarioA = parseFloat(a.salario) || 0;
          const salarioB = parseFloat(b.salario) || 0;
          return salarioB - salarioA;
        });
        totalPostulaciones += postulacionesOrdenadas.length;

        html += `
          <div style="background: var(--gray-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-size: 1.1rem; font-weight: 700;">
              ${ico('tooth')} ${utils.escapeHtml(pub.especialidades)} - ${ico('map-pin')} ${utils.escapeHtml(pub.ciudad)}
            </h4>

            <div style="border-top: 1px solid var(--gray-200); padding-top: 1rem;">
        `;

        postulacionesOrdenadas.forEach(p => {
          const estadoColor = utils.colorEstado(p.estado);
          html += `
            <div style="background: white; border-left: 3px solid ${estadoColor}; border-radius: 6px; padding: 1rem; margin-bottom: 0.75rem;">
              <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                <div style="flex: 1; cursor: pointer;" onclick="app.stats.mostrarDetallePostulacion('${p.id}', '${utils.escapeHtml(p.nombre.replace(/'/g, "\\'"))}', '${utils.escapeHtml(p.email.replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.ciudad || '').replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.direccion || '').replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.codigo_postal || '').replace(/'/g, "\\'"))}', '${p.estado}', '${utils.escapeHtml((p.mensaje || '').replace(/'/g, "\\'").replace(/"/g, '\\"'))}')">
                  <strong style="color: var(--primary-dark); display: block; margin-bottom: 0.3rem;">${utils.escapeHtml(p.nombre)}</strong>
                  <p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('envelope-simple')} ${utils.escapeHtml(p.email)}</p>
                  ${p.ciudad ? `<p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('map-pin')} ${utils.escapeHtml(p.ciudad)}</p>` : ''}
                </div>
                <span style="background: ${estadoColor}; color: white; padding: 0.2rem 0.5rem; border-radius: 3px; font-size: var(--letra-xs); text-transform: capitalize; white-space: nowrap; margin-left: 1rem;">${utils.textoEstado(p.estado)}</span>
              </div>
              <div style="margin-top: 0.75rem; display: flex; gap: 0.5rem;">
                <button data-tooltip="Ver el detalle de esta postulación" onclick="event.stopPropagation(); app.stats.mostrarDetallePostulacion('${p.id}', '${utils.escapeHtml(p.nombre.replace(/'/g, "\\'"))}', '${utils.escapeHtml(p.email.replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.ciudad || '').replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.direccion || '').replace(/'/g, "\\'"))}', '${utils.escapeHtml((p.codigo_postal || '').replace(/'/g, "\\'"))}', '${p.estado}', '${utils.escapeHtml((p.mensaje || '').replace(/'/g, "\\'").replace(/"/g, '\\"'))}')" style="background: var(--primary-lt); color: white; border: none; padding: 0.5rem 1rem; border-radius: 4px; cursor: pointer; font-size: max(var(--letra-xs), 0.85rem);">${ico('eye')} Ver Detalles</button>
                ${utils.selectorEstado(p.id, p.estado, `event.stopPropagation(); app.stats.cambiarEstadoCandidatura(${p.id}, this.value)`)}
                ${p.estado === 'aceptada' ? `<button data-tooltip="Dejar una valoración" onclick="event.stopPropagation(); app.resenyas.abrirFormulario(${p.id}, '${utils.argJs(p.nombre)}')" style="background: var(--estado-entrevista); color: white; border: none; padding: 0.5rem 1rem; border-radius: 4px; cursor: pointer; font-size: max(var(--letra-xs), 0.85rem);">${ico('star')} Valorar</button>` : ''}
              </div>
            </div>
          `;
        });

        html += `
            </div>
          </div>
        `;
      });

      html += "</div>";

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `${titulo} (${totalPostulaciones})`;
      document.getElementById("modalInteresados").classList.add("active");
    },

    mostrarDetallePostulacion(id, nombre, email, ciudad, direccion, codigoPostal, estado, mensaje) {
      let html = `
        <div style="padding: 1.5rem;">
          <h3 style="margin-top: 0; color: var(--primary);">${utils.escapeHtml(nombre)}</h3>

          <div class="info-section">
            <h4>Contacto</h4>
            <p><strong>${ico('envelope-simple')} Email:</strong> ${utils.escapeHtml(email)}</p>
          </div>

          <div class="info-section">
            <h4>Ubicación</h4>
            ${ciudad ? `<p><strong>${ico('map-pin')} Ciudad:</strong> ${utils.escapeHtml(ciudad)}</p>` : ''}
            ${direccion ? `<p><strong>${ico('house')} Dirección:</strong> ${utils.escapeHtml(direccion)}</p>` : ''}
            ${codigoPostal ? `<p><strong>${ico('mailbox')} Código Postal:</strong> ${utils.escapeHtml(codigoPostal)}</p>` : ''}
          </div>

          <div class="info-section">
            <h4>Estado de la Postulación</h4>
            <p><strong>Estado:</strong> ${utils.textoEstado(estado)}</p>
            ${mensaje ? `<p><strong>Mensaje:</strong> ${utils.escapeHtml(mensaje)}</p>` : ''}
          </div>
        </div>
      `;

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = nombre;
      document.getElementById("modalInteresados").classList.add("active");
    },

    async mostrarListaCandidatosSimple(candidatos, titulo) {
      if (candidatos.length === 0) {
        utils.mostrarAlerta(`No hay ${titulo.toLowerCase()}`, "info");
        return;
      }

      // Agrupar por publicación y obtener especialidades
      const porPublicacion = {};

      // Primero, agrupar por publicación_id para obtener especialidades
      const porPublicacionId = {};
      candidatos.forEach(c => {
        if (!porPublicacionId[c.publicacion_id]) {
          porPublicacionId[c.publicacion_id] = {
            ciudad: c.ciudad,
            dentistas: {}
          };
        }
        if (!porPublicacionId[c.publicacion_id].dentistas[c.usuario_id]) {
          porPublicacionId[c.publicacion_id].dentistas[c.usuario_id] = c;
        }
      });

      // Obtener especialidades para cada publicación
      for (const pubId of Object.keys(porPublicacionId)) {
        try {
          const data = await utils.request(`/publicaciones/${pubId}/especialidades`, { method: 'GET' });
          const especialidades = data.especialidades ? data.especialidades.map(e => e.nombre).join(", ") : 'Sin especialidades';
          const ciudad = porPublicacionId[pubId].ciudad;
          const clave = `${especialidades}-${utils.escapeHtml(ciudad)}`;

          porPublicacion[clave] = {
            especialidades: especialidades,
            ciudad: ciudad,
            dentistas: porPublicacionId[pubId].dentistas
          };
        } catch (error) {
          console.error("Error al obtener especialidades:", error);
        }
      }

      let totalDentistas = 0;
      let html = `<div class="candidatos-list">`;

      Object.values(porPublicacion).forEach(pub => {
        const dentistas = Object.values(pub.dentistas);
        totalDentistas += dentistas.length;

        html += `
          <div style="background: var(--gray-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem;">
            <h4 style="margin: 0 0 1rem 0; color: var(--primary-dark); font-size: 1.1rem; font-weight: 700;">
              ${ico('tooth')} ${utils.escapeHtml(pub.especialidades)} - ${ico('map-pin')} ${utils.escapeHtml(pub.ciudad)}
            </h4>
            <p style="margin: 0 0 1rem 0; color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);"><strong>Dentistas coincidentes: ${dentistas.length}</strong></p>

            <div style="border-top: 1px solid var(--gray-200); padding-top: 1rem;">
        `;

        dentistas.forEach(d => {
          html += `
            <div style="background: white; border-left: 3px solid var(--primary); border-radius: 6px; padding: 1rem; margin-bottom: 0.75rem; display: flex; justify-content: space-between; align-items: center;">
              <div>
                <strong style="color: var(--primary-dark); display: block; margin-bottom: 0.3rem;">${utils.escapeHtml(d.nombre)}</strong>
                ${d.email ? `<p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('envelope-simple')} ${utils.escapeHtml(d.email)}</p>` : ''}
                ${d.ciudad ? `<p style="margin: 0.2rem 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('map-pin')} ${utils.escapeHtml(d.ciudad)}</p>` : ''}
              </div>
              <button data-tooltip="Ver el perfil completo de este dentista" class="btn-primary" onclick="app.stats.mostrarPerfilDentistaCompleto(${JSON.stringify(d).replace(/"/g, '&quot;')})" style="white-space: nowrap; margin-left: 1rem;">Ver detalles</button>
            </div>
          `;
        });

        html += `
            </div>
          </div>
        `;
      });

      html += "</div>";

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `${titulo} (${totalDentistas})`;
      document.getElementById("modalInteresados").classList.add("active");
    },

    // Tarjeta de un dentista que se ha postulado a una de nuestras publicaciones: su
    // estado, su mensaje, las respuestas de criba y las acciones. Es la de
    // "Postulaciones Recibidas", extraída aparte porque la lista de "Dentistas"
    // enseña exactamente lo mismo para quien se haya postulado.
    tarjetaCandidatoHtml(c) {
      const estadoColor = utils.colorEstado(c.estado);
      const abrir = `app.stats.abrirSolicitudDeDentista(${c.usuario_id})`;
      return `
        <div style="background: white; padding: 1rem; border-radius: 6px; margin-bottom: 0.75rem; border-left: 3px solid ${estadoColor};">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div style="flex: 1; cursor: pointer;" onclick="${abrir}">
              <strong>${utils.escapeHtml(c.nombre)}</strong>
              <p style="margin: 0.3rem 0 0 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-500);">${utils.escapeHtml(c.email)}</p>
              ${c.ciudad ? `<p style="margin: 0.2rem 0 0 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-500);">${ico('map-pin')} ${utils.escapeHtml(c.ciudad)}</p>` : ''}
            </div>
            <span style="background: ${estadoColor}; color: white; padding: 0.3rem 0.6rem; border-radius: 4px; font-size: max(var(--letra-xs), 0.8rem); text-transform: capitalize; white-space: nowrap; margin-left: 1rem;">${utils.textoEstado(c.estado)}</span>
          </div>
          ${c.mensaje ? `<p style="margin: 0.5rem 0 0 0; font-size: max(var(--letra-xs), 0.85rem); padding: 0.75rem; background: var(--primary-50); border-radius: 4px; border-left: 2px solid var(--primary-lt); color: var(--primary-dark);"><strong>Mensaje:</strong> ${utils.escapeHtml(c.mensaje)}</p>` : ''}
          ${utils.respuestasCribaHtml(c.respuestas)}
          <div style="margin-top: 0.75rem; display: flex; gap: 0.5rem;">
            <button data-tooltip="Ver el detalle de este dentista" onclick="${abrir}" style="background: var(--primary-lt); color: white; border: none; padding: 0.5rem 1rem; border-radius: 4px; cursor: pointer; font-size: max(var(--letra-xs), 0.85rem);">${ico('eye')} Ver Detalles</button>
            ${utils.selectorEstado(c.id, c.estado, `app.stats.cambiarEstadoCandidatura(${c.id}, this.value)`)}
            ${c.estado === 'aceptada' ? `<button data-tooltip="Dejar una valoración" onclick="app.resenyas.abrirFormulario(${c.id}, '${utils.argJs(c.nombre)}')" style="background: var(--estado-entrevista); color: white; border: none; padding: 0.5rem 1rem; border-radius: 4px; cursor: pointer; font-size: max(var(--letra-xs), 0.85rem);">${ico('star')} Valorar</button>` : ''}
          </div>
        </div>
      `;
    },

    // "Ver Detalles" de un dentista: abre lo mismo que en "Publicaciones de dentistas",
    // es decir, el modal de su solicitud (con su % de compatibilidad). Si no tuviera
    // solicitud publicada, se cae a su ficha de perfil, que es lo más parecido.
    async abrirSolicitudDeDentista(usuarioId) {
      const cerrarLista = () => document.getElementById("modalInteresados")?.classList.remove("active");
      try {
        const sols = await utils.request(`/publicaciones?tipo=solicitud&usuario_id=${usuarioId}&limit=1`);
        if (sols && sols.length) {
          cerrarLista();
          return app.modal.abrirDetalleConManejo(sols[0]);
        }
      } catch (error) {
        console.error("Error al abrir la solicitud del dentista:", error);
      }
      cerrarLista();
      app.perfiles.verDetalle(usuarioId);
    },

    async mostrarListaCandidatos(candidatos, titulo) {
      if (candidatos.length === 0) {
        utils.mostrarAlerta(`No hay ${titulo.toLowerCase()}`, "info");
        return;
      }

      // Agrupar por oferta
      const porOferta = {};
      candidatos.forEach(c => {
        if (!porOferta[c.publicacion_id]) {
          porOferta[c.publicacion_id] = {
            oferta_descripcion: c.oferta_descripcion,
            oferta_ciudad: c.oferta_ciudad,
            publicacion_id: c.publicacion_id,
            candidatos: []
          };
        }
        porOferta[c.publicacion_id].candidatos.push(c);
      });

      let html = `<div class="candidatos-list">`;

      const entries = Object.entries(porOferta);
      for (let idx = 0; idx < entries.length; idx++) {
        const [pubId, oferta] = entries[idx];
        let especialidadesText = '';

        try {
          const data = await utils.request(`/publicaciones/${pubId}/especialidades`, { method: 'GET' });
          if (data.especialidades && data.especialidades.length > 0) {
            especialidadesText = data.especialidades.map(e => e.nombre).join(", ");
          }
        } catch (error) {
          console.error("Error al obtener especialidades:", error);
        }

        html += `
          <div style="background: var(--gray-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.5rem; margin-bottom: 1.5rem;">
            <p style="margin: 0 0 1rem 0; color: var(--gray-800); font-size: max(var(--letra-s), 0.9rem);"><strong>${ico('tooth')} Especialidades:</strong> ${especialidadesText || 'Sin especialidades'} | <strong>${ico('map-pin')} Ciudad:</strong> ${oferta.oferta_ciudad}</p>
            <div style="border-top: 1px solid var(--gray-300); padding-top: 1rem;">
        `;

        oferta.candidatos.forEach(c => {
          html += app.stats.tarjetaCandidatoHtml(c);
        });

        html += `
            </div>
          </div>
        `;
      }

      html += "</div>";

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `${titulo} (${candidatos.length})`;
      document.getElementById("modalInteresados").classList.add("active");
    },

    async mostrarPerfilDentistaCompleto(dentista) {
      const resumenResenyas = dentista.usuario_id ? await app.resenyas.cargarResumen(dentista.usuario_id) : null;

      // Datos públicos (años de experiencia, descripción)
      let publico = null;
      let trayectoria = null;
      if (dentista.usuario_id) {
        try { publico = await utils.request(`/usuarios/${dentista.usuario_id}/publico`); } catch (e) { /* opcional */ }
        try { trayectoria = await utils.request(`/usuarios/${dentista.usuario_id}/trayectoria`); } catch (e) { /* opcional */ }
      }

      // Obtener especialidades del dentista si existen
      let especialidadesText = "";
      try {
        const publicacionesDentista = estadoApp.publicaciones.filter(p => p.usuario_id === dentista.usuario_id && p.tipo === 'solicitud');
        if (publicacionesDentista.length > 0) {
          const publicacionId = publicacionesDentista[0].id;
          const data = await utils.request(`/publicaciones/${publicacionId}/especialidades`, { method: 'GET' });
          if (data && data.especialidades && data.especialidades.length > 0) {
            especialidadesText = data.especialidades.map(e => e.nombre).join(", ");
          }
        }
      } catch (error) {
        console.error("Error al cargar especialidades:", error);
      }

      let html = `
        ${resumenResenyas ? `<div style="margin-bottom: 1rem;">${app.resenyas.resumenHtml(resumenResenyas, dentista.usuario_id, dentista.nombre)}</div>` : ''}
        <table style="width: 100%; border-collapse: collapse; margin-bottom: 1.5rem;">
          <tbody>
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); width: 30%; color: var(--primary-dark);">Nombre:</td>
              <td style="padding: 0.8rem;">${utils.escapeHtml(dentista.nombre || '-')}</td>
            </tr>
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('envelope-simple')} Email:</td>
              <td style="padding: 0.8rem;"><a href="mailto:${utils.escapeHtml(dentista.email)}" style="color: var(--primary-dark); text-decoration: none;">${utils.escapeHtml(dentista.email || '-')}</a></td>
            </tr>
            ${(dentista.telefono || dentista.movil) ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('phone')} Teléfono:</td>
              <td style="padding: 0.8rem;"><a href="tel:${utils.escapeHtml(dentista.telefono || dentista.movil)}" style="color: var(--primary-dark); text-decoration: none;">${utils.escapeHtml(dentista.telefono || dentista.movil)}</a></td>
            </tr>
            ` : ''}
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('map-pin')} Ciudad:</td>
              <td style="padding: 0.8rem;">${utils.escapeHtml(dentista.ciudad || '-')}</td>
            </tr>
            ${dentista.direccion ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('house')} Dirección:</td>
              <td style="padding: 0.8rem;">${utils.escapeHtml(dentista.direccion)}</td>
            </tr>
            ` : ''}
            ${dentista.codigo_postal ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('mailbox')} Código Postal:</td>
              <td style="padding: 0.8rem;">${utils.escapeHtml(dentista.codigo_postal)}</td>
            </tr>
            ` : ''}
            ${dentista.pais ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('globe')} País:</td>
              <td style="padding: 0.8rem;">${utils.escapeHtml(dentista.pais)}</td>
            </tr>
            ` : ''}
            ${especialidadesText ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('tooth')} Especialidades:</td>
              <td style="padding: 0.8rem;">${especialidadesText}</td>
            </tr>
            ` : ''}
            ${publico && publico.anyos_experiencia !== null && publico.anyos_experiencia !== undefined ? `
            <tr style="border-bottom: 1px solid var(--gray-200);">
              <td style="padding: 0.8rem; font-weight: 700; background: var(--primary-50); color: var(--primary-dark);">${ico('graduation-cap')} Experiencia:</td>
              <td style="padding: 0.8rem;">${publico.anyos_experiencia} año${publico.anyos_experiencia === 1 ? '' : 's'}</td>
            </tr>
            ` : ''}
          </tbody>
        </table>
        ${publico && publico.descripcion ? `
        <div style="background: var(--primary-50); border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem;">
          <h4 style="margin: 0 0 0.75rem 0; color: var(--primary-dark); font-weight: 700;">${ico('user-circle')} Sobre mí</h4>
          <p style="margin: 0; line-height: 1.6; white-space: pre-wrap;">${utils.escapeHtml(publico.descripcion)}</p>
        </div>
        ` : ''}
        ${trayectoria && trayectoria.experiencia.length > 0 ? `
        <div style="background: var(--primary-50); border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem;">
          <h4 style="margin: 0 0 0.75rem 0; color: var(--primary-dark); font-weight: 700;">${ico('briefcase')} Experiencia laboral</h4>
          ${trayectoria.experiencia.map(e => `
            <div style="margin-bottom: 0.9rem;">
              <strong>${utils.escapeHtml(e.especialidad || "")}</strong>${e.lugar ? ` · ${utils.escapeHtml(e.lugar)}` : ''}
              <p style="margin: 0.2rem 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-500);">${utils.escapeHtml(app.perfiles.rangoFechas(e.fecha_inicio, e.fecha_fin, e.actual))}</p>
              ${e.descripcion ? `<p style="margin: 0.2rem 0 0 0; font-size: max(var(--letra-s), 0.9rem); white-space: pre-wrap;">${utils.escapeHtml(e.descripcion)}</p>` : ''}
            </div>
          `).join('')}
        </div>
        ` : ''}
        ${trayectoria && trayectoria.formacion.length > 0 ? `
        <div style="background: var(--primary-50); border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem;">
          <h4 style="margin: 0 0 0.75rem 0; color: var(--primary-dark); font-weight: 700;">${ico('graduation-cap')} Formación</h4>
          ${trayectoria.formacion.map(f => `<p style="margin: 0.3rem 0;">${utils.escapeHtml(f.titulo)}${f.centro ? ` · ${utils.escapeHtml(f.centro)}` : ''}${f.anyo ? ` (${utils.escapeHtml(f.anyo)})` : ''}</p>`).join('')}
        </div>
        ` : ''}
        ${trayectoria && trayectoria.idiomas.length > 0 ? `
        <div style="background: var(--primary-50); border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem;">
          <h4 style="margin: 0 0 0.75rem 0; color: var(--primary-dark); font-weight: 700;">${ico('translate')} Idiomas</h4>
          <p style="margin: 0;">${trayectoria.idiomas.map(i => `${utils.escapeHtml(i.idioma)} (${utils.escapeHtml(i.nivel)})`).join('  ·  ')}</p>
        </div>
        ` : ''}
        ${trayectoria && trayectoria.certificaciones && trayectoria.certificaciones.length > 0 ? `
        <div style="background: var(--primary-50); border-radius: 8px; padding: 1.25rem; margin-bottom: 1.5rem;">
          <h4 style="margin: 0 0 0.75rem 0; color: var(--primary-dark); font-weight: 700;">${ico('certificate')} Certificaciones</h4>
          <p style="margin: 0;">${trayectoria.certificaciones.map(c => utils.escapeHtml(c)).join('  ·  ')}</p>
        </div>
        ` : ''}
      `;

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = "Perfil: " + dentista.nombre;
      document.getElementById("modalInteresados").classList.add("active");
    },
  },

  // ============================================
  // Módulo: Archivos
  // ============================================

  archivos: {
    async subirPortfolio() {
      const input = document.getElementById("portfolioInput");
      if (input.files.length === 0) return;

      const formData = new FormData();
      formData.append("archivo", input.files[0]);
      formData.append("tipo", "portfolio");

      try {
        const response = await utils.requestForm("/archivos/upload", formData);
        utils.mostrarAlerta("Archivo subido exitosamente", "success");
        input.value = '';
        app.archivos.cargarArchivosUsuario();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async subirFoto() {
      const input = document.getElementById("fotoInput");
      if (input.files.length === 0) return;

      const formData = new FormData();
      formData.append("archivo", input.files[0]);
      formData.append("tipo", "foto");

      try {
        await utils.requestForm("/archivos/upload", formData);
        utils.mostrarAlerta("Foto subida exitosamente", "success");
        input.value = '';
        app.archivos.cargarArchivosUsuario();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async subirLogo() {
      const input = document.getElementById("logoInput");
      if (input.files.length === 0) return;

      const formData = new FormData();
      formData.append("archivo", input.files[0]);
      formData.append("tipo", "logo");

      try {
        const response = await utils.requestForm("/archivos/upload", formData);
        utils.mostrarAlerta(estadoApp.tipoUsuario === 'clinica' ? "Logo subido correctamente" : "Foto subida correctamente", "success");
        input.value = '';
        app.archivos.cargarArchivosUsuario();
        // El hero de la página principal usa la foto de estadoApp.usuario: se
        // actualiza aquí para que se vea sin recargar ni volver a iniciar sesión.
        if (estadoApp.usuario && response.archivo) {
          estadoApp.usuario.foto_perfil_archivo_id = response.archivo.id;
          localStorage.setItem("usuario", JSON.stringify(estadoApp.usuario));
          app.ui.pintarHeroNombre();
        }
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    manejarDrop(event, tipo) {
      event.preventDefault();
      const zone = event.currentTarget;
      zone.classList.remove('dragover');

      const files = event.dataTransfer.files;
      if (files.length > 0) {
        const inputIds = { portfolio: "portfolioInput", foto: "fotoInput", logo: "logoInput" };
        const input = document.getElementById(inputIds[tipo]);
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(files[0]);
        input.files = dataTransfer.files;

        if (tipo === 'portfolio') {
          app.archivos.subirPortfolio();
        } else if (tipo === 'logo') {
          app.archivos.subirLogo();
        } else {
          app.archivos.subirFoto();
        }
      }
    },

    async cargarArchivosUsuario() {
      if (!estadoApp.usuario) return;

      // Si el servidor tarda en despertar (Render en frío), la petición al abrir el
      // perfil puede tardar varios segundos. Si mientras tanto se sube o se elimina
      // un archivo, esa segunda petición termina antes y pinta el estado correcto;
      // cuando la primera llega tarde, pisaría ese estado con uno ya viejo. Se anota
      // qué petición es la última lanzada y se descarta cualquier respuesta que no lo sea.
      const peticion = (app.archivos._peticionArchivos = (app.archivos._peticionArchivos || 0) + 1);
      try {
        const archivos = await utils.request(`/archivos/usuario/${estadoApp.usuario.id}`);
        if (peticion !== app.archivos._peticionArchivos) return;
        estadoApp.archivosUsuario = archivos;
        app.archivos.renderizarArchivos();
      } catch (error) {
        console.error(error);
      }
    },

    renderizarArchivos() {
      // Renderizar Logo (clínica) / Foto (dentista) de perfil: una sola imagen que
      // sustituye a la anterior.
      const logo = estadoApp.archivosUsuario.find(a => a.tipo === 'logo');
      const logoContainer = document.getElementById("logoContainer");
      if (logoContainer) {
        const esClinica = estadoApp.tipoUsuario === 'clinica';
        const etiqueta = esClinica ? "logo" : "foto";
        const zonaSubida = `
          <div class="drag-drop-zone" id="logoDropZone" ondrop="event.preventDefault(); app.archivos.manejarDrop(event, 'logo')" ondragover="event.preventDefault(); document.getElementById('logoDropZone').classList.add('dragover')" ondragleave="document.getElementById('logoDropZone').classList.remove('dragover')">
            <p>${esClinica ? `${ico('image')} Sube el logo de tu clínica` : `${ico('camera')} Sube tu foto`} (JPG/PNG, máx 5 MB)</p>
            <span>Arrastra y suelta o haz clic para seleccionar</span>
            <input type="file" id="logoInput" accept=".jpg,.jpeg,.png,.gif,.webp" style="display: none;" onchange="app.archivos.subirLogo()">
          </div>
          <button data-tooltip="Seleccionar la imagen" class="btn-primary" style="width: 100%; margin-top: 1rem;" onclick="document.getElementById('logoInput').click()">Seleccionar archivo</button>`;
        logoContainer.innerHTML = logo
          ? `<div class="foto-item" style="max-width:200px;">
               <img src="${utils.urlArchivo(logo.id, true)}" alt="${esClinica ? 'Logo' : 'Foto'} de perfil" loading="lazy">
               <button class="foto-eliminar" data-tooltip="Eliminar ${etiqueta}" onclick="app.archivos.eliminar(${logo.id})">${ico('x')}</button>
             </div>
             <p style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);margin:.8rem 0 .3rem;">Sube otra imagen para reemplazar tu ${etiqueta}.</p>
             ${zonaSubida}`
          : zonaSubida;
      }

      // Renderizar galería de fotos (clínicas)
      const fotos = estadoApp.archivosUsuario.filter(a => a.tipo === 'foto');
      const fotosGallery = document.getElementById("fotosGallery");
      if (fotosGallery) {
        if (fotos.length > 0) {
          fotosGallery.innerHTML = fotos.map(f => `
            <div class="foto-item">
              <img src="${utils.urlArchivo(f.id)}" alt="Foto de la clínica" loading="lazy">
              <button class="foto-eliminar" data-tooltip="Eliminar foto" onclick="app.archivos.eliminar(${f.id})">${ico('x')}</button>
            </div>
          `).join('');
        } else {
          fotosGallery.innerHTML = utils.vacioHtml("camera", "Aún no has subido fotos", "Se ven en el perfil de tu clínica.");
        }
      }
      // Al llegar al máximo, se oculta la zona de arrastrar/soltar y el botón: no
      // tiene sentido dejar subir un quinto archivo que el servidor va a rechazar.
      app.archivos._aplicarLimite("foto", fotos.length, this.MAX_FOTOS, "fotosDropZone", "fotoAddBtn", "fotosLimite", "fotos");

      // Renderizar Book: un único archivo que sustituye al anterior, igual que el
      // logo (subir uno nuevo reemplaza al que hubiera).
      const portfolio = estadoApp.archivosUsuario.find(a => a.tipo === 'portfolio');
      const portfolioContainer = document.getElementById("portfolioContainer");
      if (portfolioContainer) {
        const zonaSubida = `
          <div class="drag-drop-zone" id="portfolioDropZone" ondrop="event.preventDefault(); app.archivos.manejarDrop(event, 'portfolio')" ondragover="event.preventDefault(); document.getElementById('portfolioDropZone').classList.add('dragover')" ondragleave="document.getElementById('portfolioDropZone').classList.remove('dragover')">
            <p>${ico('book-open')} Sube tu Book (PDF o imagen, máx 60 MB, 1 archivo)</p>
            <span>Arrastra y suelta o haz clic para seleccionar</span>
            <input type="file" id="portfolioInput" accept=".pdf,.jpg,.jpeg,.png,.gif" style="display: none;" onchange="app.archivos.subirPortfolio()">
          </div>
          <button data-tooltip="Seleccionar el archivo de tu Book" class="btn-primary" style="width: 100%; margin-top: 1rem;" onclick="document.getElementById('portfolioInput').click()">Seleccionar archivo</button>`;
        portfolioContainer.innerHTML = portfolio
          ? `<div style="background: var(--primary-50); padding: 1.5rem; border-radius: 8px; border-left: 4px solid var(--colaboracion);">
               <p style="font-weight: 700; color: var(--colaboracion); margin-bottom: 0.5rem;">${ico('book-open')} ${utils.escapeHtml(portfolio.nombre_archivo)}</p>
               <p style="font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500); margin-bottom: 1rem;">Subido el ${utils.formatearFecha(portfolio.creado_en)} · ${utils.formatearTamanyo(portfolio.tamanyo)}</p>
               <div style="display: flex; gap: 0.8rem;">
                 <a href="${utils.urlArchivo(portfolio.id)}" class="btn-primary btn-small" style="text-decoration: none; display: inline-block;">Descargar</a>
                 <button data-tooltip="Eliminar este archivo" class="btn-outline btn-small" onclick="app.archivos.eliminar(${portfolio.id})">Eliminar</button>
               </div>
             </div>
             <p style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);margin:1rem 0 .3rem;">Sube otro archivo para reemplazarlo.</p>
             ${zonaSubida}`
          : zonaSubida;
      }
    },

    // Tope de fotos "de galería" (no sustituyen a la anterior, se acumulan), igual
    // que MAX_ARCHIVOS_POR_TIPO en el servidor.
    MAX_FOTOS: 4,

    // Oculta la zona de subida y el botón de añadir cuando ya se llegó al máximo, y
    // deja un aviso en su lugar. El servidor igualmente lo rechazaría, pero así no se
    // deja intentar una subida condenada a fallar.
    _aplicarLimite(tipo, cuantos, limite, idDropZone, idBoton, idAviso, sustantivo) {
      const dropZone = document.getElementById(idDropZone);
      const boton = document.getElementById(idBoton);
      const aviso = document.getElementById(idAviso);
      const alcanzado = cuantos >= limite;
      if (dropZone) dropZone.style.display = alcanzado ? "none" : "";
      if (boton) boton.style.display = alcanzado ? "none" : "";
      if (aviso) {
        aviso.style.display = alcanzado ? "block" : "none";
        aviso.textContent = alcanzado ? `Has llegado al máximo de ${limite} ${sustantivo}. Elimina uno para poder subir otro.` : "";
      }
    },

    async eliminar(id) {
      if (!await utils.confirmar("¿Estás seguro de que deseas eliminar este archivo?", "Eliminar")) return;

      try {
        await utils.request(`/archivos/${id}`, { method: "DELETE" });
        utils.mostrarAlerta("Archivo eliminado", "success");
        // Se quita también en memoria y se repinta al momento: no hace falta esperar
        // a la recarga (que además, si el servidor tardó en despertar, podría llegar
        // tarde con la lista de antes de borrar y devolver el archivo a la vista).
        estadoApp.archivosUsuario = estadoApp.archivosUsuario.filter(a => a.id !== id);
        app.archivos.renderizarArchivos();
        app.archivos.cargarArchivosUsuario();
        // Si era el logo/foto activo, se desvincula también en memoria: si no, el
        // hero seguiría pintando una imagen que ya no existe hasta la próxima sesión.
        if (estadoApp.usuario && estadoApp.usuario.foto_perfil_archivo_id === id) {
          estadoApp.usuario.foto_perfil_archivo_id = null;
          localStorage.setItem("usuario", JSON.stringify(estadoApp.usuario));
          app.ui.pintarHeroNombre();
        }
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Selector de municipio + provincia (dataset window.MUNICIPIOS_ES)
  // ============================================

  ciudades: {
    lista() { return window.MUNICIPIOS_ES || []; },

    NO_ESTA: "Elige la ciudad de la lista que sale al escribir: así te encuentran por zona",

    // Busca en el catálogo el municipio que el usuario ha escrito (sin distinguir
    // mayúsculas ni acentos). Devuelve { m, p } o null si no es un municipio conocido:
    // sirve para exigir una ciudad que luego se pueda situar en el mapa. Con varios
    // municipios del mismo nombre, prefiere el de la provincia ya elegida.
    resolver(texto, provinciaElegida) {
      const norm = (t) => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
      const buscado = norm(texto);
      if (!buscado) return null;
      const coincidencias = this.lista().filter(m => norm(m.m) === buscado);
      if (!coincidencias.length) return null;
      return coincidencias.find(m => m.p === provinciaElegida) || coincidencias[0];
    },

    // Monta un autocompletado sobre un input de ciudad que, al elegir un municipio,
    // rellena el input (oculto) de provincia y un span opcional con su etiqueta.
    montar(inputCiudad, inputProvincia, labelProvincia, alElegir) {
      if (!inputCiudad || inputCiudad.dataset.autocompleteMontado) return;
      inputCiudad.dataset.autocompleteMontado = "1";
      const cont = inputCiudad.parentElement;
      cont.style.position = "relative";

      const drop = document.createElement("div");
      drop.style.cssText = "position:absolute;left:0;right:0;top:100%;z-index:60;background:white;border:1px solid var(--gray-200);border-radius:6px;max-height:220px;overflow:auto;display:none;box-shadow:0 4px 12px rgba(0,0,0,.12);";
      cont.appendChild(drop);
      const cerrar = () => { drop.style.display = "none"; };
      const fijarProvincia = (valor) => {
        if (inputProvincia) inputProvincia.value = valor || "";
        if (labelProvincia) labelProvincia.textContent = valor ? `· Provincia: ${valor}` : "";
      };

      inputCiudad.addEventListener("input", () => {
        const q = inputCiudad.value.trim().toLowerCase();
        fijarProvincia(""); // hasta que se elija un municipio válido, no hay provincia
        if (q.length < 2) { cerrar(); return; }
        const res = this.lista().filter(m => m.m.toLowerCase().includes(q)).slice(0, 20);
        if (!res.length) { cerrar(); return; }
        drop.innerHTML = res.map(m =>
          `<div class="ciudad-op" data-m="${utils.escapeHtml(m.m)}" data-p="${utils.escapeHtml(m.p)}" style="padding:.5rem .75rem;cursor:pointer;">${utils.escapeHtml(m.m)} <span style="color:var(--gray-500);">(${utils.escapeHtml(m.p)})</span></div>`
        ).join("");
        drop.style.display = "block";
      });

      drop.addEventListener("mousedown", (e) => {
        const op = e.target.closest(".ciudad-op");
        if (!op) return;
        inputCiudad.value = op.dataset.m;
        fijarProvincia(op.dataset.p);
        cerrar();
        // Elegir del catálogo cuenta como fijar la ciudad: se avisa por callback (p. ej.
        // para recargar la búsqueda), sin re-disparar el "input" que abriría el desplegable.
        if (typeof alElegir === "function") alElegir(op.dataset.m, op.dataset.p);
      });

      inputCiudad.addEventListener("blur", () => setTimeout(cerrar, 150));
    }
  },

  // ============================================
  // Módulo: Aviso "indica tu ciudad"
  //
  // Sin ciudad, un usuario no sale en el mapa, ni en las búsquedas por radio, ni recibe
  // avisos por cercanía. Las cuentas antiguas pudieron registrarse sin ella: al entrar se
  // les pide una vez por sesión (pueden aplazarlo).
  // ============================================

  ciudad: {
    async comprobar() {
      if (!estadoApp.usuario) return;
      let perfil;
      try {
        perfil = await utils.request("/auth/mi-perfil");
      } catch (e) {
        return;
      }
      if (!estadoApp.usuario) return;

      // El usuario guardado en el navegador puede ser de antes de un cambio hecho en otro
      // dispositivo (o de antes de existir el logo): se pone al día el nombre y el logo/foto
      // que enseña el hero, con el perfil que ya se acaba de pedir.
      if (estadoApp.usuario.nombre !== perfil.nombre || (estadoApp.usuario.foto_perfil_archivo_id ?? null) !== (perfil.foto_perfil_archivo_id ?? null)) {
        estadoApp.usuario.nombre = perfil.nombre;
        estadoApp.usuario.foto_perfil_archivo_id = perfil.foto_perfil_archivo_id ?? null;
        try { localStorage.setItem("usuario", JSON.stringify(estadoApp.usuario)); } catch (e) { /* sin localStorage */ }
        app.ui.pintarHeroNombre();
      }

      const faltas = await this._faltas(perfil);
      this.pintarAviso(faltas);
      if (!faltas.ciudad) return;
      // La ventana sale una vez por sesión; el aviso de arriba se queda hasta que la indique
      try { if (sessionStorage.getItem("ciudadAplazada")) return; } catch (e) { /* sin sessionStorage */ }
      this.abrir();
    },

    // Qué se pierde sin ciudad, según el rol
    _textoSinCiudad() {
      return estadoApp.tipoUsuario === "clinica"
        ? "Sin la ciudad, tu clínica no sale en el mapa ni en las búsquedas por distancia, y no sabemos a qué dentistas de la zona avisar. Si ya diste tu dirección, la usaremos como tu primera sede."
        : "Sin tu ciudad no sales en el mapa ni en las búsquedas por distancia de las clínicas, y no te llegan avisos de suplencias y colaboraciones cerca de ti.";
    },

    abrir() {
      document.getElementById("ciudadAvisoTexto").textContent = this._textoSinCiudad();
      app.ciudades.montar(document.getElementById("ciudadAvisoInput"), document.getElementById("ciudadAvisoProvincia"), document.getElementById("ciudadAvisoProvinciaLabel"));
      document.getElementById("modalCiudad").classList.add("active");
    },

    // Lo que le falta al perfil para que el matching le encuentre: la ciudad (los dos
    // roles) y, el dentista, alguna especialidad
    async _faltas(perfil) {
      const faltas = { ciudad: !(perfil.ciudad && perfil.ciudad.trim()), especialidad: false };
      if (estadoApp.tipoUsuario === "dentista") {
        try {
          const data = await utils.request("/auth/mi-especialidades");
          faltas.especialidad = !(data.especialidades || []).length;
        } catch (e) { /* si no se sabe, no se avisa */ }
      }
      return faltas;
    },

    // Aviso fijo arriba de la plataforma mientras al perfil le falte algo de eso: la
    // ventana de la ciudad se puede dejar para más tarde, pero esto no se va hasta que
    // se complete
    pintarAviso(faltas = {}) {
      const aviso = document.getElementById("avisoSinCiudad");
      if (!aviso) return;
      if ((!faltas.ciudad && !faltas.especialidad) || !estadoApp.usuario) { aviso.style.display = "none"; return; }
      const lineas = [
        faltas.ciudad && `<p><strong>Tu ciudad.</strong> ${utils.escapeHtml(this._textoSinCiudad())}</p>`,
        faltas.especialidad && `<p><strong>Tu especialidad.</strong> Sin ella no te llegan los avisos de las ofertas que la piden ni sales cuando una clínica busca por especialidad.</p>`
      ].filter(Boolean).join("");
      aviso.innerHTML = `
        <div>
          <strong>${ico('map-pin')} Completa tu perfil</strong>
          ${lineas}
        </div>
        <div class="aviso-sin-ciudad-botones">
          ${faltas.ciudad ? `<button type="button" class="btn-primary" onclick="app.ciudad.abrir()">Indicar mi ciudad</button>` : ""}
          ${faltas.especialidad ? `<button type="button" class="btn-primary" onclick="app.rutas.abrirPerfil('datos')">Elegir mi especialidad</button>` : ""}
        </div>`;
      aviso.style.display = "flex";
    },

    // Tras cambiar los datos en Mi perfil o la ciudad: el aviso se quita (o vuelve) sin abrir la ventana
    async refrescarAviso() {
      if (!estadoApp.usuario) return;
      try {
        const perfil = await utils.request("/auth/mi-perfil");
        this.pintarAviso(await this._faltas(perfil));
      } catch (e) { /* se queda como estaba */ }
    },

    aplazar() {
      try { sessionStorage.setItem("ciudadAplazada", "1"); } catch (e) { /* sin sessionStorage */ }
      document.getElementById("modalCiudad").classList.remove("active");
    },

    async guardar() {
      const municipio = app.ciudades.resolver(document.getElementById("ciudadAvisoInput").value, document.getElementById("ciudadAvisoProvincia").value);
      if (!municipio) {
        utils.mostrarAlerta("Elige tu ciudad de la lista", "error");
        return;
      }
      try {
        await utils.request("/auth/ciudad", { method: "PUT", body: JSON.stringify({ ciudad: municipio.m, provincia: municipio.p }) });
        document.getElementById("modalCiudad").classList.remove("active");
        utils.mostrarAlerta("Ciudad guardada", "success");
        app.onboarding.refrescar();
        // Ya sale en el mapa y en las búsquedas por distancia
        app.ciudad.refrescarAviso();
        if (estadoApp.enMapa) app.publicaciones.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Perfil
  // ============================================

  perfil: {
    async cargar() {
      if (!estadoApp.usuario) return;

      // Mostrar/ocultar tabs según tipo de usuario
      const tabLogo = document.getElementById("tabLogo");
      if (estadoApp.tipoUsuario === 'clinica') {
        document.getElementById("tabDatos").style.display = "inline-block";
        document.getElementById("tabTrayectoria").style.display = "none";
        document.getElementById("tabCv").style.display = "none";
        document.getElementById("tabPortfolio").style.display = "none";
        this.prepararApartados("clinica");
        // El test de compatibilidad lo responden los dos: la clínica dice cómo es
        document.getElementById("tabCompatibilidad").style.display = "inline-block";
        document.getElementById("tabFotos").style.display = "inline-block";
        if (tabLogo) {
          tabLogo.style.display = "inline-block";
          tabLogo.textContent = "Logo";
          tabLogo.setAttribute("data-tooltip", "Sube el logo de tu clínica para que aparezca junto a su nombre");
        }
        // El título es el nombre de la clínica: identifica de quién es el perfil
        // mejor que un rótulo genérico. Si aún no se conoce, se cae al rótulo.
        document.getElementById("perfilTitle").textContent =
          estadoApp.usuario?.nombre || "Datos de la clínica";
        app.sedes.cargar();
      } else {
        document.getElementById("tabDatos").style.display = "inline-block";
        document.getElementById("tabTrayectoria").style.display = "inline-block";
        document.getElementById("tabCv").style.display = "inline-block";
        document.getElementById("tabPortfolio").style.display = "inline-block";
        this.prepararApartados("dentista");
        document.getElementById("tabCompatibilidad").style.display = "inline-block";
        document.getElementById("tabFotos").style.display = "none";
        if (tabLogo) {
          tabLogo.style.display = "inline-block";
          tabLogo.textContent = "Foto";
          tabLogo.setAttribute("data-tooltip", "Sube tu foto para que aparezca junto a tu nombre");
        }
        // El título es el nombre del dentista, igual que la clínica se titula con el
        // suyo. Si aún no se conoce, se cae al rótulo genérico.
        document.getElementById("perfilTitle").textContent =
          estadoApp.usuario?.nombre || "Mi perfil";
        app.trayectoria.cargar();
      }

      app.perfil.mostrarFormularioEdicion();

      // Archivos: CV/portfolio para dentistas, fotos para clínicas
      app.archivos.cargarArchivosUsuario();
    },

    // Pestañas Empleo, Suplencias y Colaboraciones (los tres apartados de la búsqueda). El
    // dentista indica ahí su disponibilidad; la clínica ve sus ofertas de suplencia y de
    // colaboración (su empleo son las ofertas de empleo, en "Mis ofertas").
    prepararApartados(rol) {
      const clinica = rol === "clinica";
      document.getElementById("modalPerfil").dataset.rol = rol;
      document.getElementById("tabEmpleo").style.display = clinica ? "none" : "inline-block";
      document.getElementById("tabSuplencias").style.display = "inline-block";
      document.getElementById("tabColaboraciones").style.display = "inline-block";
      document.getElementById("tabSuplencias").setAttribute("data-tooltip", clinica ? "Tus ofertas de suplencia" : "Días del calendario para suplencias");
      document.getElementById("tabColaboraciones").setAttribute("data-tooltip", clinica ? "Tus ofertas de colaboración" : "Días de la semana para colaboraciones");
      app.disponibilidad._cargada = false;
    },

    // Las ofertas de suplencia o de colaboración de la clínica, con la tarjeta de siempre
    async cargarOfertasPropias(tipo) {
      const cont = document.getElementById(tipo === "suplencia" ? "perfilListaSuplencia" : "perfilListaColaboracion");
      cont.innerHTML = utils.siluetas({ tarjetas: 2 });
      try {
        const [lista, contexto] = await Promise.all([
          utils.request(`/publicaciones?usuario_id=${estadoApp.usuario.id}&tipo=${tipo}&limit=100`),
          app.publicaciones.contextoTarjetas()
        ]);
        const nombre = tipo === "suplencia" ? "ofertas de suplencia" : "ofertas de colaboración";
        cont.innerHTML = lista.length
          ? `<div class="publicaciones publicaciones-en-modal">${lista.map(p => app.publicaciones.tarjetaHtml(p, contexto)).join("")}</div>`
          : utils.vacioHtml(tipo === "suplencia" ? "siren" : "handshake", `No tienes ${nombre} activas`, "Pulsa «Publicar nueva» para crear una.");
      } catch (error) {
        cont.innerHTML = `<p style="color:var(--danger);">${utils.escapeHtml(error.message)}</p>`;
      }
    },

    // Desde la pestaña de una clínica: abre la ventana de publicar en ese tipo
    publicarNueva(tipo) {
      app.modal.cerrarPerfil();
      app.modal.abrirPublicar();
      document.getElementById(tipo === "suplencia" ? "tabBtnSuplencia" : "tabBtnColaboracion")?.click();
    },

    switchTab(tab) {
      document.querySelectorAll("#modalPerfil .tab-content").forEach(el => el.classList.remove("active"));
      document.querySelectorAll("#modalPerfil .tab-btn").forEach(el => el.classList.remove("active"));

      document.getElementById(`tab-${tab}`).classList.add("active");
      const boton = document.querySelector(`#modalPerfil .tab-btn[onclick*="'${tab}'"]`);
      boton.classList.add("active");
      boton.scrollIntoView({ block: "nearest", inline: "center" }); // en el móvil la fila se desliza

      // La pestaña de CV muestra una vista previa generada a partir de Mis datos + Trayectoria
      if (tab === 'cv' && estadoApp.tipoUsuario === 'dentista') {
        app.perfil.renderPreviewCv();
      }
      if (["empleo", "suplencias", "colaboraciones"].includes(tab)) {
        if (estadoApp.tipoUsuario === 'dentista') {
          // Una sola vez por apertura: las tres pestañas se guardan juntas, y recargar al
          // cambiar de pestaña borraría lo que se acaba de marcar sin guardar
          if (!app.disponibilidad._cargada) app.disponibilidad.cargar();
        } else if (tab !== "empleo") {
          this.cargarOfertasPropias(tab === "suplencias" ? "suplencia" : "colaboracion");
        }
      }
      // El test de compatibilidad lo responden los dos lados con las mismas preguntas
      if (tab === 'compatibilidad') {
        app.preferencias.cargar();
      }
    },

    // Las sedes se muestran dentro de "Mis datos", pero su marcado vive fuera del
    // contenedor que se reconstruye en cada render. Estas dos funciones lo mueven de
    // un sitio a otro en vez de duplicarlo: así el formulario de alta y toda la
    // lógica de app.sedes siguen siendo los mismos de siempre.
    aparcarSedes() {
      const bloque = document.getElementById("bloqueSedes");
      const aparcadero = document.getElementById("modalPerfil");
      if (bloque && aparcadero && bloque.parentElement !== aparcadero) {
        bloque.style.display = "none";
        aparcadero.appendChild(bloque);
      }
    },

    colocarSedes() {
      const bloque = document.getElementById("bloqueSedes");
      const ancla = document.getElementById("anclaSedes");
      if (!bloque || !ancla) return;
      ancla.appendChild(bloque);
      bloque.style.display = "block";
    },

    async mostrarFormularioEdicion() {
      const misDatosContainer = document.getElementById("misDatosContainer");

      // El bloque de sedes se mete dentro de este formulario, así que hay que sacarlo
      // ANTES de reconstruirlo: `innerHTML = …` borra los hijos, y con ellos se
      // llevaría por delante el bloque y sus campos.
      app.perfil.aparcarSedes();

      try {
        // Obtener datos completos del usuario desde el backend
        const u = await utils.request("/auth/mi-perfil");

        if (!u) {
          utils.mostrarAlerta("Error al cargar perfil", "error");
          return;
        }

      if (estadoApp.tipoUsuario === 'clinica') {
        misDatosContainer.innerHTML = `
          <form class="campos" id="formPerfilEmpresa" onsubmit="app.perfil.guardar(event)">
            <div class="form-group">
              <label>Nombre de la clínica</label>
              <input type="text" id="perfilNombre" value="${utils.escapeHtml(u.nombre)}" required>
            </div>

            <div class="form-group">
              <label>Email</label>
              <input type="email" id="perfilEmail" value="${utils.escapeHtml(u.email)}" required>
              <small>Se enviará un email de confirmación al cambiar</small>
              ${u.email_verificado
                ? `<small style="color: var(--success); font-weight: 600; margin-top: 0.3rem; display: block;">${ico('check')} Email verificado</small>`
                : `<small style="color: var(--warning-tinta); margin-top: 0.3rem; display: block;">${ico('warning')} Email sin verificar
                     <button data-tooltip="Reenviar el correo de verificación" type="button" class="btn-text btn-small" onclick="app.auth.reenviarVerificacion()">Reenviar correo</button>
                   </small>`}
            </div>

            <div class="form-group">
              <label class="casilla">
                <input type="checkbox" id="perfilRecibirEmails" ${u.recibir_emails ? 'checked' : ''}>
                Recibir avisos por email (postulaciones, mensajes, cambios de estado)
              </label>
            </div>

            <div class="form-group medio">
              <label>Fijo</label>
              <input type="tel" id="perfilTelefono" value="${utils.escapeHtml(u.telefono || '')}">
            </div>

            <div class="form-group medio">
              <label>Móbil</label>
              <input type="tel" id="perfilMovil" value="${utils.escapeHtml(u.movil || '')}">
            </div>

            <div class="form-group">
              <label>Dirección</label>
              <input type="text" id="perfilDireccion" value="${utils.escapeHtml(u.direccion || '')}">
            </div>

            <div class="form-group medio">
              <label>Código Postal</label>
              <input type="text" id="perfilCodigoPostal" value="${utils.escapeHtml(u.codigo_postal || '')}">
            </div>

            <div class="form-group">
              <label>Ciudad</label>
              <input type="text" id="perfilCiudad" value="${utils.escapeHtml(u.ciudad || '')}">
            </div>

            <div class="form-group medio">
              <label>País</label>
              <input type="text" id="perfilPais" value="${utils.escapeHtml(u.pais || '')}">
            </div>

            <div class="form-group">
              <label>Descripción de la clínica</label>
              <textarea id="perfilDescripcion" placeholder="Cuenta cómo es tu clínica: equipo, instalaciones, filosofía de trabajo...">${utils.escapeHtml(u.descripcion || '')}</textarea>
            </div>

            <div class="form-group">
              <label>Especialidades que ofrece</label>
              <div id="especialidadesContainer" class="opciones">
                <!-- Se llenarán dinámicamente -->
              </div>
            </div>

            <div class="form-group">
              <label>${ico('microscope')} Equipamiento de la clínica</label>
              <div id="clinicaEquipamientoContainer" class="opciones"></div>
            </div>

            <hr style="margin: 1.5rem 0; border: none; border-top: 1px solid var(--gray-200);">

            <div class="form-group">
              <label>Contraseña actual</label>
              <input type="password" id="perfilPasswordActual" autocomplete="current-password" placeholder="Solo si cambias la contraseña o el email" style="margin-bottom: 0.8rem;">

              <label>Nueva contraseña (opcional)</label>
              <input type="password" id="perfilPasswordNueva" autocomplete="new-password" placeholder="Deja vacío si no quieres cambiar" style="margin-bottom: 0.8rem;">

              <label>Confirmar contraseña (debe coincidir)</label>
              <input type="password" id="perfilPasswordConfirma" autocomplete="new-password" placeholder="Repite la nueva contraseña">
              <small>Si no cambias contraseña ni email, deja estos tres campos en blanco.</small>
            </div>

            <div class="modal-acciones">
              <button data-tooltip="Deshacer los cambios y salir del modo edición" type="button" class="btn-outline" onclick="app.perfil.cancelarEdicion()">${ico('x-circle')} Deshacer cambios</button>
              <button data-tooltip="Guardar los cambios de tu perfil" type="submit" class="btn-primary">${ico('floppy-disk')} Guardar cambios</button>
            </div>
          </form>
          <hr style="margin: 1.5rem 0; border: none; border-top: 1px solid var(--gray-200);">
          <div id="anclaSedes"></div>
          <div class="zona-peligro">
            <h4>${ico('warning')} Zona de peligro</h4>
            <p>Eliminar tu cuenta borra tus datos personales, archivos y ${utils.nombrePropias(true)} de forma irreversible. Los mensajes y reseñas que compartiste con otros usuarios quedarán anonimizados.</p>
            <button data-tooltip="Eliminar tu cuenta de forma permanente" type="button" class="btn-outline btn-small" style="border-color: var(--danger); color: var(--danger);" onclick="app.perfil.eliminarCuenta()">Eliminar mi cuenta</button>
          </div>
        `;

        app.perfil.colocarSedes();

        // Equipamiento de la clínica (vale para todas sus sedes)
        try {
          await app.catalogos.cargar();
          const equip = await utils.requestOpcional("/auth/mi-equipamiento");
          app.catalogos.renderizarEquipamientoPerfil(equip?.equipamiento || []);
        } catch (e) {
          console.error("No se pudo cargar el equipamiento:", e);
        }

        // Cargar especialidades para empresa
        await app.perfil.cargarEspecialidades();
      } else {
        misDatosContainer.innerHTML = `
          <form class="campos" id="formPerfilCandidato" onsubmit="app.perfil.guardar(event)">
            <div class="form-group">
              <label>Nombre Completo</label>
              <input type="text" id="perfilNombre" value="${utils.escapeHtml(u.nombre)}" required>
            </div>

            <div class="form-group">
              <label>Email</label>
              <input type="email" id="perfilEmail" value="${utils.escapeHtml(u.email)}" required>
              <small>Se enviará un email de confirmación al cambiar</small>
              ${u.email_verificado
                ? `<small style="color: var(--success); font-weight: 600; margin-top: 0.3rem; display: block;">${ico('check')} Email verificado</small>`
                : `<small style="color: var(--warning-tinta); margin-top: 0.3rem; display: block;">${ico('warning')} Email sin verificar
                     <button data-tooltip="Reenviar el correo de verificación" type="button" class="btn-text btn-small" onclick="app.auth.reenviarVerificacion()">Reenviar correo</button>
                   </small>`}
            </div>

            <div class="form-group">
              <label class="casilla">
                <input type="checkbox" id="perfilRecibirEmails" ${u.recibir_emails ? 'checked' : ''}>
                Recibir avisos por email (postulaciones, mensajes, cambios de estado)
              </label>
            </div>

            <div class="form-group">
              <label data-tooltip="Si lo desmarcas, las clínicas no verán tu perfil en 'Dentistas'. Tus solicitudes siguen publicadas y tus postulaciones no se ven afectadas." class="casilla">
                <input type="checkbox" id="perfilPerfilPublico" ${u.perfil_publico === 0 ? '' : 'checked'}>
                ${ico('eye')} Perfil visible para clínicas
              </label>
              <small>Si lo desactivas, no sales en «Dentistas» ni en el mapa, tus días y tu semana no salen en las búsquedas de las clínicas, y tu ficha, tu CV y tu Book dejan de verse. Tus solicitudes siguen publicadas: las clínicas las ven, marcadas como «perfil oculto», y pueden contactarte a través de ellas. No afecta a tus postulaciones.</small>
            </div>

            <div class="form-group medio">
              <label>Fijo</label>
              <input type="tel" id="perfilTelefono" value="${utils.escapeHtml(u.telefono || '')}">
            </div>

            <div class="form-group medio">
              <label>Móbil</label>
              <input type="tel" id="perfilMovil" value="${utils.escapeHtml(u.movil || '')}">
            </div>

            <div class="form-group">
              <label>Dirección</label>
              <input type="text" id="perfilDireccion" value="${utils.escapeHtml(u.direccion || '')}">
            </div>

            <div class="form-group medio">
              <label>Código Postal</label>
              <input type="text" id="perfilCodigoPostal" value="${utils.escapeHtml(u.codigo_postal || '')}">
            </div>

            <div class="form-group">
              <label>Ciudad</label>
              <input type="text" id="perfilCiudad" value="${utils.escapeHtml(u.ciudad || '')}" autocomplete="off" placeholder="Escribe tu municipio…">
              <input type="hidden" id="perfilProvincia" value="${utils.escapeHtml(u.provincia || '')}">
              <small>Elige un municipio de la lista para fijar la provincia. <span id="perfilProvinciaLabel">${u.provincia ? '· Provincia: ' + utils.escapeHtml(u.provincia) : ''}</span></small>
            </div>

            <div class="form-group medio">
              <label>País</label>
              <input type="text" id="perfilPais" value="${utils.escapeHtml(u.pais || '')}">
            </div>

            <div class="form-group">
              <label>Años de experiencia</label>
              <input type="number" id="perfilAnyosExperiencia" min="0" value="${u.anyos_experiencia ?? ''}" placeholder="Ej: 5">
            </div>

            <div class="form-group">
              <label>Certificaciones</label>
              <div id="certificacionesContainer" class="opciones">
                <!-- Se llenarán dinámicamente -->
              </div>
            </div>

            <div class="form-group">
              <label>Sobre mí</label>
              <textarea id="perfilDescripcion" placeholder="Cuenta tu trayectoria, formación y qué tipo de trabajo buscas...">${utils.escapeHtml(u.descripcion || '')}</textarea>
            </div>

            <div class="form-group">
              <label>Especialidades</label>
              <div id="especialidadesContainer" class="opciones">
                <!-- Se llenarán dinámicamente -->
              </div>
            </div>

            <hr style="margin: 1.5rem 0; border: none; border-top: 1px solid var(--gray-200);">

            <div class="form-group">
              <label>Contraseña actual</label>
              <input type="password" id="perfilPasswordActual" autocomplete="current-password" placeholder="Solo si cambias la contraseña o el email" style="margin-bottom: 0.8rem;">

              <label>Nueva contraseña (opcional)</label>
              <input type="password" id="perfilPasswordNueva" autocomplete="new-password" placeholder="Deja vacío si no quieres cambiar" style="margin-bottom: 0.8rem;">

              <label>Confirmar contraseña (debe coincidir)</label>
              <input type="password" id="perfilPasswordConfirma" autocomplete="new-password" placeholder="Repite la nueva contraseña">
              <small>Si no cambias contraseña ni email, deja estos tres campos en blanco.</small>
            </div>

            <div class="modal-acciones">
              <button data-tooltip="Deshacer los cambios y salir del modo edición" type="button" class="btn-outline" onclick="app.perfil.cancelarEdicion()">${ico('x-circle')} Deshacer cambios</button>
              <button data-tooltip="Guardar los cambios de tu perfil" type="submit" class="btn-primary">${ico('floppy-disk')} Guardar cambios</button>
            </div>
          </form>
          <div class="zona-peligro">
            <h4>${ico('warning')} Zona de peligro</h4>
            <p>Eliminar tu cuenta borra tus datos personales, archivos y ${utils.nombrePropias(true)} de forma irreversible. Los mensajes y reseñas que compartiste con otros usuarios quedarán anonimizados.</p>
            <button data-tooltip="Eliminar tu cuenta de forma permanente" type="button" class="btn-outline btn-small" style="border-color: var(--danger); color: var(--danger);" onclick="app.perfil.eliminarCuenta()">Eliminar mi cuenta</button>
          </div>
        `;

        // Cargar especialidades y certificaciones para candidatos
        await app.perfil.cargarEspecialidades();
        await app.perfil.cargarCertificaciones();

        // Autocompletado de municipio + provincia
        app.ciudades.montar(
          document.getElementById("perfilCiudad"),
          document.getElementById("perfilProvincia"),
          document.getElementById("perfilProvinciaLabel")
        );
      }
      } catch (error) {
        utils.mostrarAlerta("Error al cargar perfil: " + error.message, "error");
      }
    },

    async cargarCertificaciones() {
      try {
        await app.catalogos.cargar();
        const respuesta = await utils.request("/auth/mis-certificaciones");
        app.catalogos.renderizarCertificacionesPerfil(respuesta.certificaciones || []);
      } catch (error) {
        console.error("Error al cargar certificaciones:", error);
      }
    },

    async guardar(event) {
      event.preventDefault();

      const nuevoEmail = document.getElementById("perfilEmail").value;

      // Validar email format
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(nuevoEmail)) {
        utils.mostrarAlerta("Por favor ingresa un email válido", "error");
        return;
      }

      const emailCambio = nuevoEmail !== estadoApp.usuario.email;

      const datosActualizados = {
        nombre: document.getElementById("perfilNombre").value,
        email: nuevoEmail,
        telefono: document.getElementById("perfilTelefono").value || null,
        movil: document.getElementById("perfilMovil").value || null,
        ciudad: document.getElementById("perfilCiudad").value || null,
        provincia: document.getElementById("perfilProvincia")?.value || null,
        direccion: document.getElementById("perfilDireccion").value || null,
        codigo_postal: document.getElementById("perfilCodigoPostal").value || null,
        pais: document.getElementById("perfilPais").value || null,
        descripcion: document.getElementById("perfilDescripcion")?.value || null,
        anyos_experiencia: document.getElementById("perfilAnyosExperiencia")?.value || null,
        recibir_emails: document.getElementById("perfilRecibirEmails")?.checked ?? true,
        perfil_publico: document.getElementById("perfilPerfilPublico")?.checked ?? true
      };

      try {
        if (emailCambio) {
          // Si cambió el email, solicitar confirmación
          await app.perfil.solicitarCambioEmail(datosActualizados);
        } else {
          // Si no cambió el email, solo actualizar otros datos
          const response = await utils.request("/auth/actualizar-perfil", {
            method: "PUT",
            body: JSON.stringify(datosActualizados)
          });

          if (response.error) {
            utils.mostrarAlerta(response.error, "error");
            return;
          }

          estadoApp.usuario = { ...estadoApp.usuario, ...datosActualizados };

          // El título del perfil es el nombre del usuario (clínica o dentista): si
          // acaba de cambiarlo, que no se quede el anterior en la cabecera.
          if (estadoApp.usuario.nombre) {
            const titulo = document.getElementById("perfilTitle");
            if (titulo) titulo.textContent = estadoApp.usuario.nombre;
          }

          // Guardar especialidades si es candidato o empresa
          if (['dentista', 'clinica'].includes(estadoApp.tipoUsuario)) {
            const checkboxes = document.querySelectorAll('#especialidadesContainer input[type="checkbox"]');
            const especialidadesSeleccionadas = Array.from(checkboxes)
              .filter(cb => cb.checked)
              .map(cb => parseInt(cb.value));

            await utils.request("/auth/guardar-especialidades", {
              method: "POST",
              body: JSON.stringify({ especialidades: especialidadesSeleccionadas })
            });
          }

          // Equipamiento de la clínica: se guarda con el resto de "Mis datos"
          if (estadoApp.tipoUsuario === 'clinica') {
            const equipos = Array.from(
              document.querySelectorAll('#clinicaEquipamientoContainer input[type="checkbox"]:checked')
            ).map(cb => cb.value);
            await utils.request("/auth/guardar-equipamiento", {
              method: "POST",
              body: JSON.stringify({ equipamiento: equipos })
            });
            // La vista previa al publicar lo tiene cacheado: que no muestre lo viejo
            app.catalogos.equipamientoClinica = equipos;
          }

          // Guardar certificaciones (solo dentistas)
          if (estadoApp.tipoUsuario === 'dentista') {
            const certCheckboxes = document.querySelectorAll('#certificacionesContainer input[type="checkbox"]');
            const certificacionesSeleccionadas = Array.from(certCheckboxes)
              .filter(cb => cb.checked)
              .map(cb => cb.value);

            await utils.request("/auth/guardar-certificaciones", {
              method: "POST",
              body: JSON.stringify({ certificaciones: certificacionesSeleccionadas })
            });
          }

          // Cambiar contraseña si se proporcionó
          const passwordNueva = document.getElementById("perfilPasswordNueva").value;
          const passwordConfirma = document.getElementById("perfilPasswordConfirma").value;

          // Procesar cambio si hay intención: si se ingresó algo en cualquier campo
          const hayIntencionCambio = passwordNueva || passwordConfirma;

          if (hayIntencionCambio) {
            // Validar que las nuevas contraseñas coincidan
            if (passwordNueva !== passwordConfirma) {
              utils.mostrarAlerta("Las contraseñas no coinciden", "error");
              return;
            }
            if (!document.getElementById("perfilPasswordActual")?.value) {
              utils.mostrarAlerta("Escribe tu contraseña actual para cambiarla", "error");
              return;
            }

            const resPassword = await utils.request("/auth/cambiar-password", {
              method: "PUT",
              body: JSON.stringify({ passwordActual: document.getElementById("perfilPasswordActual")?.value || "", passwordNueva })
            });

            if (resPassword.error) {
              utils.mostrarAlerta("" + resPassword.error, "error");
              return;
            }

            // El servidor cierra las demás sesiones y entrega una nueva para esta
            if (resPassword.token) { estadoApp.token = resPassword.token; localStorage.setItem("token", resPassword.token); }

            // Limpiar campos de password después de guardar exitosamente
            document.getElementById("perfilPasswordNueva").value = "";
            document.getElementById("perfilPasswordConfirma").value = "";
          document.getElementById("perfilPasswordActual").value = "";
          }

          utils.mostrarAlerta("Perfil actualizado correctamente", "success");
          app.modal.cerrarPerfil();
        }
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async solicitarCambioEmail(datosActualizados) {
      try {
        // Guardar especialidades primero si es candidato o empresa
        if (['dentista', 'clinica'].includes(estadoApp.tipoUsuario)) {
          const checkboxes = document.querySelectorAll('#especialidadesContainer input[type="checkbox"]');
          const especialidadesSeleccionadas = Array.from(checkboxes)
            .filter(cb => cb.checked)
            .map(cb => parseInt(cb.value));

          await utils.request("/auth/guardar-especialidades", {
            method: "POST",
            body: JSON.stringify({ especialidades: especialidadesSeleccionadas })
          });
        }

        // Guardar certificaciones (solo dentistas)
        if (estadoApp.tipoUsuario === 'dentista') {
          const certCheckboxes = document.querySelectorAll('#certificacionesContainer input[type="checkbox"]');
          const certificacionesSeleccionadas = Array.from(certCheckboxes)
            .filter(cb => cb.checked)
            .map(cb => cb.value);

          await utils.request("/auth/guardar-certificaciones", {
            method: "POST",
            body: JSON.stringify({ certificaciones: certificacionesSeleccionadas })
          });
        }

        // Cambiar contraseña si se proporcionó (ANTES de cambiar email)
        const passwordNueva = document.getElementById("perfilPasswordNueva").value;
        const passwordConfirma = document.getElementById("perfilPasswordConfirma").value;

        // Procesar cambio si hay intención: si se ingresó algo en cualquier campo
        const hayIntencionCambio = passwordNueva || passwordConfirma;

        if (hayIntencionCambio) {
          // Validar que las nuevas contraseñas coincidan
          if (passwordNueva !== passwordConfirma) {
            utils.mostrarAlerta("Las contraseñas no coinciden", "error");
            return;
          }
          if (!document.getElementById("perfilPasswordActual")?.value) {
            utils.mostrarAlerta("Escribe tu contraseña actual para cambiarla", "error");
            return;
          }

          const resPassword = await utils.request("/auth/cambiar-password", {
            method: "PUT",
            body: JSON.stringify({ passwordActual: document.getElementById("perfilPasswordActual")?.value || "", passwordNueva })
          });

          if (resPassword.error) {
            utils.mostrarAlerta("" + resPassword.error, "error");
            return;
          }

          // El servidor cierra las demás sesiones y entrega una nueva para esta
          if (resPassword.token) { estadoApp.token = resPassword.token; localStorage.setItem("token", resPassword.token); }

          // Limpiar campos de password después de guardar exitosamente
          document.getElementById("perfilPasswordNueva").value = "";
          document.getElementById("perfilPasswordConfirma").value = "";
          document.getElementById("perfilPasswordActual").value = "";
        }

        // Solicitar cambio de email: exige la contraseña (la nueva, si se acaba de cambiar arriba)
        const passwordParaEmail = hayIntencionCambio ? passwordNueva : document.getElementById("perfilPasswordActual")?.value || "";
        if (!passwordParaEmail) {
          utils.mostrarAlerta("Escribe tu contraseña actual para cambiar el email", "error");
          return;
        }
        const response = await utils.request("/auth/solicitar-cambio-email", {
          method: "POST",
          body: JSON.stringify({
            password: passwordParaEmail,
            nuevoEmail: datosActualizados.email,
            datos: {
              nombre: datosActualizados.nombre,
              telefono: datosActualizados.telefono,
              movil: datosActualizados.movil,
              ciudad: datosActualizados.ciudad,
              direccion: datosActualizados.direccion,
              codigo_postal: datosActualizados.codigo_postal,
              pais: datosActualizados.pais
            }
          })
        });

        if (response.error) {
          utils.mostrarAlerta(response.error, "error");
          return;
        }

        // Actualizar estadoApp con los datos (sin email, que se confirmará después)
        const { email: emailNuevo, ...datosOtros } = datosActualizados;
        estadoApp.usuario = { ...estadoApp.usuario, ...datosOtros };

        // Mostrar modal de confirmación
        const modal = document.createElement('div');
        modal.className = 'modal active';
        modal.id = 'modalConfirmacionEmail';
        modal.innerHTML = `
          <div class="modal-overlay"></div>
          <div class="modal-content" style="max-width: 500px;">
            <div class="modal-header">
              <h2>Confirmación de Email</h2>
              <button data-tooltip="Cerrar" class="close-btn" onclick="document.getElementById('modalConfirmacionEmail').remove()">${ico('x')}</button>
            </div>
            <div style="padding: 1.5rem;">
              <div style="background: var(--primary-50); padding: 1rem; border-radius: 8px; border-left: 4px solid var(--primary-lt); margin-bottom: 1rem;">
                <p style="margin: 0; font-size: max(var(--letra-s), 0.95rem);">
                  ${ico('envelope-simple')} Se ha enviado un email de confirmación a <strong>${datosActualizados.email}</strong>
                </p>
              </div>
              <p style="color: var(--gray-600); margin: 1rem 0;">
                Haz clic en el link de confirmación en el email para completar el cambio de email. Tu email actual seguirá siendo válido hasta confirmar.
              </p>
              <div style="background: var(--warning-fondo); padding: 0.75rem; border-radius: 6px; border-left: 3px solid var(--warning);">
                <small style="color: var(--warning-tinta);">${ico('lightbulb')} Verifica tu carpeta de spam si no ves el email</small>
              </div>
              <button data-tooltip="Cerrar este aviso" class="btn-primary" style="width: 100%; margin-top: 1.5rem;" onclick="document.getElementById('modalConfirmacionEmail').remove(); app.perfil.cargar();">
                Entendido
              </button>
            </div>
          </div>
        `;
        document.body.appendChild(modal);

      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    cancelarEdicion() {
      app.perfil.cargar();
    },

    // Derecho de supresión: borra la cuenta previa doble confirmación
    async eliminarCuenta() {
      const seguro = await utils.confirmar(`Vas a eliminar tu cuenta y no se puede deshacer: se borrarán tus datos, tus archivos y tus ${utils.nombrePropias(true)}. ¿Quieres continuar?`, "Continuar");
      if (!seguro) return;

      const password = await utils.pedir("Para confirmar, escribe tu contraseña.", { tipo: "password", textoBoton: "Eliminar mi cuenta" });
      if (password === null) return;

      try {
        const res = await utils.request("/auth/mi-cuenta", {
          method: "DELETE",
          body: JSON.stringify({ password })
        });
        app.modal.cerrarTodosModales();
        utils.mostrarAlerta(res.mensaje || "Cuenta eliminada", "info");
        app.auth.logout();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Descarga el CV en PDF generado por el backend (fetch con token → blob)
    async descargarCvPdf() {
      try {
        const response = await fetch(`${API}/auth/mi-cv.pdf`, {
          headers: { Authorization: `Bearer ${estadoApp.token}` }
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "Error al generar el CV");
        }

        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement("a");
        enlace.href = url;
        enlace.download = `CV-${(estadoApp.usuario?.nombre || 'dentista').replace(/\s+/g, '-')}.pdf`;
        document.body.appendChild(enlace);
        enlace.click();
        enlace.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Vista previa en pantalla del CV, con los mismos datos que el PDF (Mis datos + Trayectoria)
    async renderPreviewCv() {
      const cont = document.getElementById("cvPreview");
      if (!cont) return;
      try {
        const cv = await utils.request("/auth/mi-cv");
        const u = cv.usuario || {};
        const seccion = (titulo, cuerpo) => cuerpo
          ? `<h4 style="color: var(--primary-dark); margin: 1rem 0 0.4rem;">${titulo}</h4>${cuerpo}`
          : "";

        const contacto = [u.email, u.movil || u.telefono, [u.ciudad, u.pais].filter(Boolean).join(", ")]
          .filter(Boolean).map(utils.escapeHtml).join("  ·  ");

        const valoracion = (cv.resenyas && cv.resenyas.total > 0)
          ? `<p style="color: var(--warning-tinta); font-size: max(var(--letra-xs), 0.85rem); margin: 0.3rem 0;">Valoración media: ${Math.round(cv.resenyas.media * 10) / 10}/5 (${cv.resenyas.total} reseña${cv.resenyas.total === 1 ? "" : "s"})</p>`
          : "";

        const experiencia = (u.anyos_experiencia !== null && u.anyos_experiencia !== undefined)
          ? `<p style="margin: 0.2rem 0;">${u.anyos_experiencia} año${u.anyos_experiencia === 1 ? "" : "s"} de experiencia profesional</p>` : "";

        const expLaboral = (cv.experienciaLaboral || []).map(e => {
          const rango = app.perfiles.rangoFechas(e.fecha_inicio, e.fecha_fin, e.actual);
          return `<div style="margin-bottom: 0.5rem;">
            <strong>${utils.escapeHtml(e.especialidad || "")}${e.lugar ? " · " + utils.escapeHtml(e.lugar) : ""}</strong>
            ${rango ? `<div style="color: var(--gray-500); font-size: max(var(--letra-xs), 0.85rem);">${utils.escapeHtml(rango)}</div>` : ""}
            ${e.descripcion ? `<div style="color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);">${utils.escapeHtml(e.descripcion)}</div>` : ""}
          </div>`;
        }).join("");

        const formacion = (cv.formacionLista || [])
          .map(f => `<div>${utils.escapeHtml([f.titulo, f.centro].filter(Boolean).join(" · ") + (f.anyo ? ` (${f.anyo})` : ""))}</div>`).join("");
        const idiomas = (cv.idiomasLista || []).length
          ? `<p style="margin: 0.2rem 0;">${cv.idiomasLista.map(i => `${utils.escapeHtml(i.idioma)} (${utils.escapeHtml(i.nivel)})`).join("  ·  ")}</p>` : "";
        const especialidades = (cv.especialidades || [])
          .map(e => `<div>•  ${utils.escapeHtml(e.nombre)}</div>`).join("");
        const certificaciones = (cv.certificacionesLista || [])
          .map(c => `<div>•  ${utils.escapeHtml(c.certificacion)}</div>`).join("");

        cont.innerHTML = `
          <div style="border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.25rem; background: white;">
            <h3 style="color: var(--primary-dark); margin: 0;">${utils.escapeHtml(u.nombre || "")}</h3>
            <p style="color: var(--gray-600); margin: 0.1rem 0;">Dentista</p>
            ${contacto ? `<p style="font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-600); margin: 0.3rem 0;">${contacto}</p>` : ""}
            ${valoracion}
            <hr style="border: none; border-top: 1px solid var(--gray-200); margin: 0.75rem 0;">
            ${seccion("Perfil", u.descripcion ? `<p style="margin: 0.2rem 0;">${utils.escapeHtml(u.descripcion)}</p>` : "")}
            ${seccion("Experiencia", experiencia)}
            ${seccion("Experiencia laboral", expLaboral)}
            ${seccion("Formación", formacion)}
            ${seccion("Idiomas", idiomas)}
            ${seccion("Especialidades", especialidades)}
            ${seccion("Certificaciones", certificaciones)}
          </div>`;
      } catch (error) {
        cont.innerHTML = `<p style="color: var(--danger);">${utils.escapeHtml(error.message)}</p>`;
      }
    },

    async cargarEspecialidades() {
      // Funciona tanto para candidatos como para empresas
      if (!['dentista', 'clinica'].includes(estadoApp.tipoUsuario)) return;

      try {
        // Obtener especialidades disponibles
        if (!estadoApp.especialidades || estadoApp.especialidades.length === 0) {
          await app.especialidades.cargar();
        }

        // Obtener especialidades del usuario
        const respuesta = await utils.request("/auth/mi-especialidades");
        const especialidadesUsuario = respuesta.especialidades || [];

        const container = document.getElementById("especialidadesContainer");
        if (!container) return;

        container.innerHTML = estadoApp.especialidades.map(esp => `
          <label>
            <input type="checkbox" value="${esp.id}" ${especialidadesUsuario.includes(esp.id) ? 'checked' : ''}>
            ${esp.nombre}
          </label>
        `).join('');
      } catch (error) {
        console.error("Error al cargar especialidades:", error);
      }
    }
  },

  // ============================================
  // Módulo: UI
  // ============================================

  ui: {
    statsPollingInterval: null,

    // Saludo de arriba: "Hola, Laura" o el nombre de la clínica, con su foto o logo (si
    // no tiene, un icono). Aparte de al cargar la
    // plataforma, se reutiliza al subir/borrar el logo/foto para que el cambio
    // se vea sin recargar la página.
    pintarHeroNombre() {
      const heroTitle = document.querySelector("#heroPlataforma h1");
      if (!heroTitle || !estadoApp.usuario) return;
      const esClinica = estadoApp.tipoUsuario === "clinica";
      const nombre = esClinica
        ? (estadoApp.usuario.nombre || "Mi Empresa")
        : `Hola, ${(estadoApp.usuario.nombre || "Candidato").split(" ")[0]}`;
      const avatar = utils.avatarTarjetaHtml(estadoApp.usuario.foto_perfil_archivo_id, estadoApp.tipoUsuario);
      heroTitle.innerHTML = `${avatar}<span>${utils.escapeHtml(nombre)}</span>`;
      document.querySelector(".cuenta-avatar").innerHTML = avatar;
      document.getElementById("menuCuentaNombre").textContent = estadoApp.usuario.nombre || "";
    },

    iniciarActualizacionAutomatica() {
      // Detener pollings anteriores si existen
      if (this.statsPollingInterval) clearInterval(this.statsPollingInterval);
      if (this.badgePollingInterval) clearInterval(this.badgePollingInterval);

      // Actualizar stats cada 3 minutos; no son datos que cambien al segundo,
      // así que no hace falta más frecuencia y se ahorran peticiones al backend
      this.statsPollingInterval = setInterval(async () => {
        // Con la pestaña en segundo plano, esperar a que vuelva a estar visible
        if (document.visibilityState !== "visible") return;
        try {
          await app.ui.actualizarStats();
        } catch (error) {
          console.error("Error al actualizar stats:", error);
        }
      }, 180000);

      // El contador de mensajes no leídos sí debe reaccionar rápido: se comprueba
      // cada 20 s (consulta ligera) para que el número rojo aparezca casi al momento.
      this.badgePollingInterval = setInterval(() => {
        if (document.visibilityState !== "visible") return;
        app.chat.actualizarContador();
        app.notificaciones.actualizar();
      }, 20000);

      // Y al volver a la pestaña, refrescar los contadores de inmediato
      if (!this._visibilidadBadgeListener) {
        this._visibilidadBadgeListener = () => {
          if (document.visibilityState === "visible" && estadoApp.usuario) {
            app.chat.actualizarContador();
            app.notificaciones.actualizar();
          }
        };
        document.addEventListener("visibilitychange", this._visibilidadBadgeListener);
      }
    },

    detenerActualizacionAutomatica() {
      if (this.statsPollingInterval) {
        clearInterval(this.statsPollingInterval);
        this.statsPollingInterval = null;
      }
      if (this.badgePollingInterval) {
        clearInterval(this.badgePollingInterval);
        this.badgePollingInterval = null;
      }
    },

    // Especialidades y catálogos solo hacen falta dentro de la plataforma. Antes se pedían
    // al arrancar, y con el servidor gratuito dormido (arranque en frío) la landing no
    // salía —ni los botones de entrar— hasta que respondía. Idempotente.
    async cargarCatalogos() {
      if (app.ui._catalogosCargados) return;
      // En paralelo: con el servidor dormido cada petición puede tardar, y así se espera una vez
      await Promise.all([app.especialidades.cargar(), app.catalogos.cargar()]);
      app.catalogos.renderizarFiltros();
      app.ui._catalogosCargados = true;
    },

    // Despierta el servidor en segundo plano cuando llega un visitante sin sesión, para
    // que esté listo cuando pulse "Entrar". Sin avisos ni esperas en pantalla: la respuesta
    // se ignora. Solo se hace por una visita real, no a intervalos. Petición CORS normal (el
    // backend admite este origen): en modo "no-cors" la bloqueaba la cabecera
    // Cross-Origin-Resource-Policy de helmet y dejaba un error en la consola.
    despertarServidor() {
      try {
        fetch(API + "/salud", { cache: "no-store" }).catch(() => {});
      } catch (e) { /* sin red: ya fallará lo que el usuario intente */ }
    },

    async init() {
      if (estadoApp.token && estadoApp.usuario) {
        // La plataforma sale de inmediato; ella misma pide los catálogos (ver mostrarPlataforma).
        // Se espera a que acabe antes de seguir un enlace de correo (#suplencias,
        // #mis-publicaciones…): si no, la vista inicial ("Todas") llegaba después y
        // tapaba la que abría el enlace.
        try { await app.ui.mostrarPlataforma(); } catch (e) { console.error(e); }
      } else {
        // La landing sale al instante, sin esperar al servidor
        app.ui.mostrarLanding();
        app.ui.despertarServidor();
      }

      // Enlaces llegados por correo (verificación, restablecer contraseña…)
      app.auth.procesarEnlacesDeCorreo();
    },

    mostrarLanding() {
      document.getElementById("portada").style.display = "block";
      document.getElementById("heroPlataforma").style.display = "none";
      document.getElementById("statsContainer").style.display = "none";
      document.getElementById("mainContainer").style.display = "none";
      document.body.classList.remove("con-sesion");
      document.getElementById("navButtonsLanding").style.display = "flex";
      app.landing.vigilarBotones();
      document.getElementById("navButtonsLogueado").style.display = "none";
    },

    async mostrarPlataforma() {
      utils.ocultarElementos("portada");
      document.getElementById("heroPlataforma").style.display = "block";
      document.getElementById("mainContainer").style.display = "block";
      document.getElementById("navButtonsLanding").style.display = "none";
      document.getElementById("navButtonsLogueado").style.display = "flex";
      document.body.classList.add("con-sesion");
      app.chat.actualizarContador();
      app.notificaciones.actualizar();
      app.onboarding.refrescar();

      // Las imágenes se piden con un testimonio de archivos: hay que tenerlo antes de pintarlas
      await utils.cargarTokenArchivos();

      // Actualizar texto del hero según tipo de usuario
      app.ui.pintarHeroNombre();
      // Lo que publica cada uno: la clínica, ofertas; el dentista, solicitudes
      document.getElementById("btnPublicar").setAttribute("data-tooltip", estadoApp.tipoUsuario === "clinica"
        ? "Publicar una oferta (de empleo, suplencia o colaboración)"
        : "Publicar una solicitud (de empleo o colaboración)");
      const btnMisPublicaciones = document.getElementById("btnPublicaciones");
      btnMisPublicaciones.textContent = `Mis ${utils.nombrePropias(true)}`;
      document.querySelector("#menuMisPublicaciones span").textContent = btnMisPublicaciones.textContent;
      btnMisPublicaciones.setAttribute("data-tooltip", `Ver las ${utils.nombrePropias(true)} que has publicado`);
      const filtersTitle = document.getElementById("filtrosTitle");
      const btnTodas = document.getElementById("btnTodas");


      if (estadoApp.tipoUsuario === 'clinica') {
        filtersTitle.textContent = "";
        filtersTitle.style.display = "none";
        document.getElementById("filterEquipamientoGroup").style.display = "none";
        document.getElementById("filterCertificacionGroup").style.display = "block";
        const btnPerfilesClinica = document.getElementById("btnPerfiles");
        utils.ponerTexto(btnPerfilesClinica, "[[stethoscope]] Dentistas");
        btnPerfilesClinica.title = "Dentistas abiertos a cambios profesionales";
        btnTodas.textContent = "Solicitudes de dentistas";
        btnTodas.setAttribute("data-tooltip", "Ver las solicitudes que publican los dentistas");
      } else {
        // Dentista
        filtersTitle.textContent = "Clínicas";
        filtersTitle.style.display = "block";
        document.getElementById("filterEquipamientoGroup").style.display = "block";
        document.getElementById("filterCertificacionGroup").style.display = "none";
        const btnPerfilesDentista = document.getElementById("btnPerfiles");
        utils.ponerTexto(btnPerfilesDentista, "[[hospital]] Clínicas");
        btnPerfilesDentista.title = "Ver perfiles de clínicas";
        btnTodas.textContent = "Ofertas de clínicas";
        btnTodas.setAttribute("data-tooltip", "Ver las ofertas que publican las clínicas");
      }

      estadoApp.filtros.soloMias = false;
      estadoApp.vistaActual = "publicaciones";
      app.exportar.actualizarBoton();
      app.filtros.activarPestanya(document.getElementById("btnTodas"));

      // Tras iniciar sesión o registrarse (sin recargar la página) los catálogos aún no se
      // han pedido: la landing ya no los carga
      await app.ui.cargarCatalogos();

      // Esta es la vista inicial ("Todas"), así que hay que rellenar el desplegable de
      // ciudad aquí también: fuera de aquí solo se rellena al cambiar de pestaña con
      // app.filtros.mostrarTodas(), que esta carga inicial no pasa por él.
      app.filtros.cargarCiudadesLista();

      await app.publicaciones.cargar();
      await app.ui.actualizarStats();

      // Si la cuenta no tiene ciudad, se pide (una vez por sesión)
      app.ciudad.comprobar();

      app.ui.iniciarActualizacionAutomatica();
      app.rutas.seguirPendiente();
    },

    async actualizarStats() {
      try {
        if (!estadoApp.usuario) return; // el usuario pudo cerrar sesión mientras esto cargaba

        const statsGrid = document.getElementById("statsGrid");
        const statsContainer = document.getElementById("statsContainer");

        // Ni la clínica ni el dentista tienen ya panel de cifras: sus accesos viven en
        // la barra de búsqueda ("Mis Postulaciones", etc.). Sin tarjetas se oculta el
        // recuadro entero, que si no quedaría un panel vacío.
        statsGrid.innerHTML = "";
        if (statsContainer) statsContainer.style.display = "none";
      } catch (error) {
        console.error(error);
      }
    },

    async renderizarPublicaciones() {
      const container = document.getElementById("publicacionesContainer");
      // Ya vienen sin repetir: el que publica una colaboración sale por ella (ver /perfiles)
      const dentistas = estadoApp.dentistasDisponibles || [];

      // El mapa enseña estos mismos resultados, situados (ver mapa.js)
      app.mapa.sincronizarVista();
      if (estadoApp.enMapa) return app.mapa.pintar(estadoApp.publicaciones, dentistas);

      // En "Mis …" se listan las propias; en el resto, las de la otra parte
      const nombreListado = estadoApp.filtros.soloMias ? utils.nombrePropias(true)
        : (estadoApp.tipoUsuario === "clinica" && estadoApp.filtros.verSuplencias ? "dentistas con días para suplencias" : utils.nombreAjenas(true));
      if (estadoApp.publicaciones.length === 0 && dentistas.length === 0) {
        container.innerHTML = estadoApp.filtros.soloMias
          ? utils.vacioHtml("megaphone", `No tienes ${nombreListado}`, "Lo que publiques saldrá aquí, con quién se ha postulado.", `<button class="btn-primary" onclick="app.modal.abrirPublicar()">${ico("plus")} Publicar</button>`)
          : utils.vacioHtml("magnifying-glass", `No hay ${nombreListado}`, "Intenta cambiar los filtros o vuelve más tarde.");
        return;
      }

      const contexto = await app.publicaciones.contextoTarjetas();
      const html = estadoApp.publicaciones.map(pub => app.publicaciones.tarjetaHtml(pub, contexto));

      const botonCargarMas = estadoApp.hayMasPublicaciones
        ? `<div style="text-align: center; margin-top: 2rem;">
             <button data-tooltip="Cargar más ${nombreListado}" class="btn-outline" onclick="app.publicaciones.cargar(${estadoApp.paginaActual + 1})">Cargar más</button>
           </div>`
        : "";

      // Separado por apartados (empleo, suplencias, colaboraciones), con un título cada
      // uno cuando se mezclan. Las suplencias que busca una clínica son dentistas.
      // En "Mis …" no hace falta; en el resto, también cuando solo salen dentistas (las
      // suplencias de una clínica), que no tienen resumen del servidor
      const resumen = estadoApp.filtros.soloMias ? null : app.publicaciones.resumenBusqueda(dentistas);
      const cuerpo = (resumen?.de ? `<p class="resumen-busqueda">${utils.escapeHtml(resumen.de)}</p>` : "")
        + app.publicaciones.agruparHtml(estadoApp.publicaciones, html, {
          dentistas, diasElegidos: app.filtros.diasElegidos(), totales: resumen?.porTipo
        });

      container.innerHTML = `${cuerpo}${botonCargarMas}`;
    }
  },

  // ============================================
  // Módulo: Perfiles (fichas navegables de usuarios)
  // ============================================

  perfiles: {
    async cargar() {
      if (!estadoApp.usuario) {
        utils.mostrarAlerta("Debes iniciar sesión", "error");
        return;
      }
      const rol = estadoApp.tipoUsuario === 'clinica' ? 'dentista' : 'clinica';
      const q = document.getElementById("filterQ").value;
      // En "Dentistas" (clínica) la ciudad viene del desplegable; si no se elige
      // ninguna, no se filtra y salen todos, ordenados por ciudad más abajo.
      const ciudad = app.filtros.ciudadSeleccionada();
      const especialidad = document.getElementById("filterEspecialidad").value;
      const radioKm = document.getElementById("filterRadio")?.value || "";

      let url = `/perfiles?rol=${rol}`;
      if (q) url += `&q=${encodeURIComponent(q)}`;
      if (ciudad) url += `&ciudad=${encodeURIComponent(ciudad)}`;
      if (especialidad) url += `&especialidad=${especialidad}`;
      if (radioKm && ciudad) url += `&radioKm=${radioKm}`;

      app.publicaciones.mostrarSiluetas("perfiles");
      try {
        // La clínica: cuántos dentistas con el perfil oculto salen igualmente en
        // "Solicitudes de dentistas" (por sus solicitudes), con los mismos filtros
        const qsOcultos = new URLSearchParams({ tipo: "solicitud,colaboracion", autor: "dentista" });
        if (ciudad) qsOcultos.set("ciudad", ciudad);
        if (ciudad && radioKm) qsOcultos.set("radioKm", radioKm);
        if (especialidad) qsOcultos.set("especialidad", especialidad);
        const [data, resumen] = await Promise.all([
          utils.request(url),
          rol === "dentista" ? utils.request(`/publicaciones/resumen?${qsOcultos}`).catch(() => null) : null
        ]);
        const perfiles = data.perfiles || [];
        this._ocultos = resumen?.autores_ocultos || 0;

        // Ordenar por ciudad y, a igualdad de ciudad, por especialidad (la primera del
        // perfil, que ya viene alfabetizada del backend). Los perfiles sin ciudad van al
        // final para no encabezar la lista.
        perfiles.sort((a, b) => {
          const ciudadA = (a.ciudad || "").trim().toLowerCase();
          const ciudadB = (b.ciudad || "").trim().toLowerCase();
          if (ciudadA !== ciudadB) {
            if (!ciudadA) return 1;
            if (!ciudadB) return -1;
            return ciudadA.localeCompare(ciudadB, "es");
          }
          const espA = ((a.especialidades || [])[0] || "").toLowerCase();
          const espB = ((b.especialidades || [])[0] || "").toLowerCase();
          return espA.localeCompare(espB, "es");
        });

        this.render(perfiles);
      } catch (error) {
        app.publicaciones.quitarSiluetas("app.perfiles.cargar()");
        utils.mostrarAlerta(error.message, "error");
      }
    },

    render(perfiles) {
      const container = document.getElementById("publicacionesContainer");
      if (!perfiles.length) {
        container.innerHTML = utils.vacioHtml("users", "No hay perfiles", "Prueba a cambiar los filtros.");
        return;
      }
      // Cuántos son y cuántos salen en la búsqueda ("Ofertas de clínicas" / "Solicitudes de
      // dentistas") y en el mapa: los que tienen algo activo. Un dentista sale también por
      // lo que marca en su perfil (días para suplencias o semana para colaboraciones).
      const clinicas = perfiles[0].tipo === "clinica";
      const enBusqueda = perfiles.filter(p => (p.publicaciones || []).length
        || (!clinicas && (p.disponibilidad?.suplencias || (p.disponibilidad?.semanal || []).length))).length;
      const resumen = clinicas
        ? `${perfiles.length} ${perfiles.length === 1 ? "clínica" : "clínicas"} · ${enBusqueda} con ofertas activas (salen en «Ofertas de clínicas» y en el mapa)`
        : `${perfiles.length} ${perfiles.length === 1 ? "dentista" : "dentistas"} · ${enBusqueda} con solicitudes o disponibilidad (salen en «Solicitudes de dentistas» y en el mapa)`;
      const ocultos = clinicas ? 0 : (this._ocultos || 0);
      const notaOcultos = ocultos
        ? ` · además, ${ocultos} ${ocultos === 1 ? "dentista con el perfil oculto sale" : "dentistas con el perfil oculto salen"} solo por sus solicitudes`
        : "";
      container.innerHTML = `<p class="resumen-busqueda">${resumen}${notaOcultos}</p>${this.tarjetasHtml(perfiles)}`;
    },

    // Chip de especialidad, con el color del tipo de perfil
    chipEspecialidad(nombre, esClinica) {
      const fondo = esClinica ? "rgba(0, 82, 180,.1)" : "rgba(7, 112, 76,.15)";
      const color = esClinica ? "var(--primary)" : "var(--colaboracion)";
      return `<span class="badge" style="background:${fondo};color:${color};font-weight:600;">${utils.escapeHtml(nombre)}</span>`;
    },

    tarjetasHtml(perfiles) {
      return `<div class="publicaciones">${perfiles.map(p => this.tarjetaHtml(p)).join("")}</div>`;
    },

    // Apartado de la ficha con lo que tiene activo: los mismos botones que su tarjeta
    seccionPublicaciones(u) {
      const titulo = u.tipo === "clinica" ? "Ofertas de empleo, suplencias y colaboraciones" : "Solicitudes de empleo y colaboraciones";
      return `<div class="info-section"><h4>${ico('megaphone')} ${titulo}</h4>${this.botonesPublicaciones(u)}</div>`;
    },

    // "Dentistas disponibles" de una suplencia o colaboración: cada dentista con su
    // tarjeta de siempre, más a cuántos km está y qué días suyos coinciden
    disponiblesHtml(dentistas, formatearDia) {
      return `<p style="color:var(--gray-500);margin:0 0 1rem;">${dentistas.length} dentista${dentistas.length === 1 ? "" : "s"} con disponibilidad en tus días:</p>
        <div class="publicaciones publicaciones-en-modal">${dentistas.map(d => this.tarjetaHtml(d, {
          extraHtml: `<p style="margin:0 0 1rem;font-size:max(var(--letra-s), .9rem);"><span style="color:var(--success);font-weight:600;">${ico('check-circle')} Coincide:</span> ${utils.escapeHtml((d.dias_coincidentes || []).map(formatearDia).join(", "))}${d.km != null && d.km > 0 ? ` <span style="color:var(--gray-500);">· ${ico('ruler')} a ~${d.km} km</span>` : ""}</p>`
        })).join("")}</div>`;
    },

    JORNADAS: { completa: "Jornada completa", parcial: "Jornada parcial", ambas: "Jornada completa o parcial" },

    // "Disponible ya" / "Disponible desde el 3 nov": cuándo puede empezar un dentista
    textoDesde(desde) {
      if (!desde) return "";
      return desde <= app.calendario.hoyISO()
        ? "[[check-circle]] Disponible ya"
        : `[[calendar-dots]] Disponible desde el ${utils.formatearFecha(desde)}`;
    },

    // Disponibilidad de un dentista en chips: desde cuándo, jornada, días de suplencia y
    // semana de colaboración (`disponibilidad` de backend/resumen-perfiles.js). Con
    // `diasElegidos` (filtro de días del mapa), dice cuáles de ellos tiene libres.
    chipsDisponibilidad(disp, diasElegidos = []) {
      if (!disp) return [];
      const chips = [];
      if (disp.desde) chips.push(this.textoDesde(disp.desde));
      if (disp.jornada) chips.push(`[[clock]] ${this.JORNADAS[disp.jornada] || ""}`);
      const coinciden = disp.suplencias && disp.suplencias.coinciden;
      if (coinciden) {
        const n = diasElegidos.length;
        const cuantos = n === 1 ? "Libre" : (coinciden.length === n ? `Libre los ${n} días` : `Libre ${coinciden.length} de ${n} días`);
        chips.push(`[[check-circle]] ${cuantos}: ${coinciden.map(d => utils.formatearDia(d)).join(", ")}`);
      } else if (disp.suplencias) {
        const dias = disp.suplencias.dias;
        chips.push(`[[siren]] Suplencias: ${dias} ${dias === 1 ? "día" : "días"} (desde el ${utils.formatearDia(disp.suplencias.proxima)})`);
      }
      if ((disp.semanal || []).length) chips.push(`[[handshake]] Semana: ${utils.formatearDiasSemanaCompacto(disp.semanal)}`);
      return chips;
    },

    // Lo que publica cada rol, en tres apartados que no se mezclan: empleo (oferta de la
    // clínica o solicitud del dentista), suplencias y colaboraciones
    gruposPublicacion(autorTipo) {
      return autorTipo === "clinica"
        ? [["oferta", "[[briefcase]] Ofertas de empleo"], ["suplencia", "[[siren]] Suplencias"], ["colaboracion", "[[handshake]] Colaboraciones"]]
        : [["solicitud", "[[briefcase]] Solicitudes de empleo"], ["colaboracion", "[[handshake]] Colaboraciones"]];
    },

    nombreGrupo(tipo, autorTipo) {
      return (this.gruposPublicacion(autorTipo).find(([t]) => t === tipo) || [])[1] || "";
    },

    // Un botón por apartado con lo que tiene activo ("Ofertas de empleo (2)",
    // "Suplencias (1)"…), que abre solo ese apartado. `por_tipo` y `publicaciones`
    // salen de backend/resumen-perfiles.js (en el mapa, solo lo que casa con los filtros).
    botonesPublicaciones(p) {
      const autor = p.tipo === "clinica" ? "clinica" : "dentista";
      const ids = (p.publicaciones || []).map(Number);
      const botones = this.gruposPublicacion(autor)
        .filter(([tipo]) => (p.por_tipo || {})[tipo] > 0)
        .map(([tipo, nombre]) => `<button type="button" class="btn-outline btn-small" onclick="app.publicaciones.verDeUsuario([${ids.join(",")}], '${utils.argJs(p.nombre)}', '${autor}', '${tipo}')">${utils.conIconos(nombre)} (${p.por_tipo[tipo]})</button>`);
      if (botones.length) return `<div class="botones-publicaciones">${botones.join("")}</div>`;
      const nada = autor === "clinica" ? "Sin ofertas de empleo, suplencias ni colaboraciones activas" : "Sin solicitudes de empleo ni colaboraciones activas";
      return `<p style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);margin:.2rem 0 1rem;">${nada}</p>`;
    },

    chipsHtml(textos) {
      return textos.map(t => `<span class="badge badge-texto">${utils.conIconos(t)}</span>`).join("");
    },

    // Tarjeta de una clínica o un dentista. Es la misma en los listados "Clínicas" y
    // "Dentistas", en el mapa y en "Dentistas disponibles": se vea donde se vea, enseña
    // lo mismo (los datos salen de backend/resumen-perfiles.js). Opciones:
    //   lugar: texto de ubicación en vez de la ciudad (p. ej. la sede en el mapa)
    //   diasElegidos: días del filtro del mapa, para decir cuáles tiene libres
    //   extraHtml: una línea más propia de donde se enseña (km, días que coinciden…)
    //   accionesExtra: botones de más (p. ej. "Cómo llegar")
    tarjetaHtml(p, { lugar = null, diasElegidos = [], extraHtml = "", accionesExtra = "" } = {}) {
      const esClinica = p.tipo === "clinica";
      const ciudadLabel = lugar || (utils.ciudadConProvincia(p.ciudad, p.provincia) || "Ubicación no indicada");
      const especialidades = p.especialidades || [];
      // Se muestran TODAS las especialidades juntas (los chips fluyen en la misma
      // fila y saltan solas si no caben), sin recortar con un "+N".
      const chips = especialidades.map(e => this.chipEspecialidad(e, esClinica)).join("");
      const disponibilidad = esClinica ? [] : this.chipsDisponibilidad(p.disponibilidad, diasElegidos);
      // Contactar: con sesión, a alguien del otro rol (la clínica al dentista y el
      // dentista a la clínica)
      const puedeContactar = estadoApp.usuario && estadoApp.tipoUsuario !== p.tipo && Number(estadoApp.usuario.id) !== Number(p.id);
      return `
        <article class="card tarjeta ${esClinica ? "type-oferta" : "type-solicitud"}" onclick="utils.clicEnTarjeta(event, () => app.perfiles.verDetalle(${Number(p.id)}, true))">
          <div class="tarjeta-cabecera">
            ${utils.avatarTarjetaHtml(p.foto_perfil_archivo_id, p.tipo)}
            <div>
              <h3><button type="button" class="tarjeta-titulo" onclick="app.perfiles.verDetalle(${Number(p.id)}, true)">${utils.escapeHtml(p.nombre)}</button></h3>
              <p class="tarjeta-lugar">${utils.escapeHtml(ciudadLabel)}${p.anyos_experiencia !== null && p.anyos_experiencia !== undefined ? ` · ${p.anyos_experiencia} años de experiencia` : ""}</p>
            </div>
          </div>
          ${chips
            ? `<div class="badges">${chips}</div>`
            : `<p style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);margin:.2rem 0 1rem;">${esClinica ? "Especialidades no indicadas" : "Sin especialidades indicadas"}</p>`}
          ${p.descripcion ? `<p style="color:var(--gray-500);font-size:max(var(--letra-s), .9rem);margin:.2rem 0 1rem;line-height:1.5;">${utils.escapeHtml(p.descripcion.slice(0, 150))}${p.descripcion.length > 150 ? "…" : ""}</p>` : ""}
          ${esClinica ? "" : (disponibilidad.length
            ? `<div class="badges">${this.chipsHtml(disponibilidad)}</div>`
            : `<p style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);margin:.2rem 0 1rem;">Sin disponibilidad indicada</p>`)}
          ${this.botonesPublicaciones(p)}
          ${extraHtml}
          <div class="tarjeta-pie"><div class="tarjeta-acciones">
            <button data-tooltip="Ver este perfil" class="btn-primary" onclick="app.perfiles.verDetalle(${Number(p.id)}, true)">Ver perfil</button>
            ${puedeContactar ? this.botonesContacto(p.id, p.nombre, esClinica ? "clinica" : "dentista") : ""}
            ${accionesExtra}
          </div></div>
        </article>`;
    },

    // Chat y correo con una clínica o un dentista, como iconos (tarjetas)
    botonesContacto(id, nombre, tipo) {
      const arg = utils.argJs(nombre || (tipo === "clinica" ? "esta clínica" : "este dentista"));
      return utils.botonIcono("chat-circle-dots", "Iniciar chat", `app.perfiles.iniciarChat(${Number(id)}, '${arg}')`)
        + utils.botonIcono("envelope-simple", "Enviar un correo", `app.perfiles.contactar(${Number(id)}, '${arg}', '${tipo}')`);
    },

    // Abre el modal de contacto con un mensaje editable pre-rellenado, para que
    // el usuario vea y ajuste lo que se enviará antes de pulsar "Enviar". Si ya
    // había contactado antes con este perfil, se avisa primero (arriba del todo)
    // y solo después se deja editar y reenviar el mensaje.
    async contactar(perfilId, perfilNombre, perfilTipo) {
      if (!estadoApp.usuario) {
        utils.mostrarAlerta("Debes iniciar sesión", "error");
        return;
      }
      estadoApp.perfilContactoActual = { id: perfilId, nombre: perfilNombre || "este perfil" };

      const titulo = document.getElementById("contactarPerfilTitulo");
      if (titulo) titulo.textContent = `Contactar con ${estadoApp.perfilContactoActual.nombre}`;

      const errorDiv = document.getElementById("contactarPerfilError");
      if (errorDiv) errorDiv.style.display = "none";

      const avisoDiv = document.getElementById("contactarPerfilAviso");
      if (avisoDiv) avisoDiv.style.display = "none";

      document.getElementById("contactarPerfilForm").hidden = false;
      document.getElementById("contactarPerfilAyuda").style.display = "";
      document.getElementById("contactarPerfilEtiqueta").textContent = "Mensaje de mail";

      // Mensaje por defecto según quién contacta (editable)
      const textarea = document.getElementById("contactarPerfilMensaje");
      const porDefecto = estadoApp.tipoUsuario === "clinica"
        ? `Hola, hemos visto tu perfil en DentalJobs y nos gustaría hablar contigo sobre una posible contratación.`
        : `Hola, me interesa vuestra clínica y me gustaría poder hablar con vosotros sobre posibles oportunidades.`;
      textarea.value = porDefecto;

      document.getElementById("modalContactarPerfil").classList.add("active");
      textarea.focus();

      // En segundo plano: si ya había un contacto, se enseña el mensaje que se envió (o
      // el que envió la otra persona). Si falla, se puede escribir y enviar igualmente.
      const data = await utils.requestOpcional("/contactos-perfil");
      if (!data || estadoApp.perfilContactoActual?.id !== perfilId) return;
      const enviado = (data.enviados || []).find(c => c.perfil_id === perfilId);
      const recibido = !enviado && (data.recibidos || []).find(c => c.solicitante_id === perfilId);
      if (enviado || recibido) this._mostrarContactoAnterior(enviado, recibido, textarea, porDefecto);
    },

    _mostrarContactoAnterior(enviado, recibido, textarea, porDefecto) {
      const c = enviado || recibido;
      const aceptado = c.estado === "aceptada";
      const nombre = estadoApp.perfilContactoActual.nombre;
      // Al aceptar cambia la fecha del contacto: solo es la del mensaje mientras está pendiente
      const cuando = c.estado === "pendiente" ? ` el ${utils.formatearFecha(c.actualizado_en || c.creado_en)}` : "";
      const titulo = !c.mensaje ? `Ya estás en contacto con ${nombre}.`
        : enviado ? `Ya le escribiste${cuando}:`
        : `${nombre} ya te escribió${cuando}:`;
      // Si lo había rechazado y ahora le quiere escribir, abrir el chat lo vuelve a aceptar
      const boton = aceptado || (recibido && c.estado !== "pendiente")
        ? `<button type="button" class="btn-outline btn-small" onclick="app.perfiles.abrirChatDelContacto()">${ico("chat-circle-dots")} Abrir el chat</button>`
        : recibido
          ? `<button type="button" class="btn-outline btn-small" onclick="app.perfiles.cerrarContactarModal(); app.chat.abrir()">${ico("chat-circle-dots")} Responder en Mensajes</button>`
          : "";
      const aviso = document.getElementById("contactarPerfilAviso");
      aviso.innerHTML = `<strong>${utils.escapeHtml(titulo)}</strong>` +
        (c.mensaje ? `<blockquote>${utils.escapeHtml(c.mensaje)}</blockquote>` : "") + boton;
      aviso.style.display = "block";

      if (recibido) {
        // El servidor no deja abrir un segundo hilo: se contesta desde Mensajes
        document.getElementById("contactarPerfilForm").hidden = true;
        return;
      }
      document.getElementById("contactarPerfilEtiqueta").textContent = "Escribirle otra vez";
      document.getElementById("contactarPerfilAyuda").style.display = aceptado ? "none" : ""; // ya pueden chatear
      if (textarea.value === porDefecto) textarea.value = ""; // si ya había empezado a escribir, no se toca
    },

    abrirChatDelContacto() {
      const { id, nombre } = estadoApp.perfilContactoActual;
      this.cerrarContactarModal();
      this.iniciarChat(id, nombre);
    },

    // Chat directo con un dentista: abre el canal (contacto ya aceptado en el backend)
    // y lleva a la conversación, sin pasar por la solicitud de contacto.
    async iniciarChat(perfilId, perfilNombre) {
      if (!estadoApp.usuario) {
        utils.mostrarAlerta("Debes iniciar sesión", "error");
        return;
      }
      try {
        await utils.request(`/perfiles/${perfilId}/chat-directo`, { method: "POST" });
        app.modal.cerrarTodosModales();
        document.getElementById("modalChat").classList.add("active");
        await app.chat.abrirConversacion(perfilId, perfilNombre);
        app.chat.iniciarPolling();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    cerrarContactarModal() {
      document.getElementById("modalContactarPerfil").classList.remove("active");
      estadoApp.perfilContactoActual = null;
    },

    async enviarContacto() {
      const perfil = estadoApp.perfilContactoActual;
      if (!perfil) return;

      const errorDiv = document.getElementById("contactarPerfilError");
      const mensaje = (document.getElementById("contactarPerfilMensaje").value || "").trim();
      if (!mensaje) {
        errorDiv.textContent = "Escribe un mensaje antes de enviar.";
        errorDiv.style.display = "block";
        return;
      }

      try {
        const data = await utils.request("/contactos-perfil", {
          method: "POST",
          body: JSON.stringify({ perfil_id: perfil.id, mensaje })
        });
        errorDiv.style.display = "none";
        this.cerrarContactarModal();
        // yaContactado: ya le habías escrito antes; se avisa, pero se deja enviar
        // igualmente (el mensaje se suma al mismo hilo, no bloquea como antes).
        utils.mostrarAlerta(
          data.yaContactado
            ? "Mensaje enviado. Ya habías contactado con este perfil antes."
            : "Solicitud de contacto enviada. Podréis chatear cuando la acepten.",
          "success"
        );
      } catch (error) {
        errorDiv.textContent = error.message || "Error al enviar el contacto";
        errorDiv.style.display = "block";
      }
    },

    // `encima`: la ficha se abre sobre otro modal (la lista de candidatos) y debe verse
    // por delante; al cerrarla se vuelve a esa lista.
    async verDetalle(id, encima = false) {
      try {
        const u = await utils.request(`/usuarios/${id}/publico`);
        const html = u.tipo === "clinica"
          ? await this.fichaClinica(u, id)
          : await this.fichaDentista(u, id);

        document.getElementById("detalleTitle").innerHTML = u.tipo === "clinica" ? `${ico("hospital")} Clínica` : `${ico("stethoscope")} Dentista`;
        document.getElementById("detalleBody").innerHTML = html;
        app.modal.mostrarDetalle(encima);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Todo el Book en un ZIP. El endpoint pide sesión, así que no vale un enlace
    // normal: se pide con el token y se descarga el blob resultante.
    async descargarBookCompleto(id, nombre, boton) {
      const textoOriginal = boton ? boton.innerHTML : null;
      if (boton) { boton.disabled = true; boton.textContent = "Preparando…"; }
      try {
        const respuesta = await fetch(`${API}/archivos/book/${id}.zip`, {
          headers: { Authorization: `Bearer ${estadoApp.token}` }
        });
        if (!respuesta.ok) {
          const data = await respuesta.json().catch(() => ({}));
          throw new Error(data.error || "No se ha podido preparar el Book");
        }

        const blob = await respuesta.blob();
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement("a");
        enlace.href = url;
        enlace.download = `Book-${(nombre || "dentista").replace(/\s+/g, "-")}.zip`;
        document.body.appendChild(enlace);
        enlace.click();
        enlace.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      } finally {
        if (boton) { boton.disabled = false; boton.innerHTML = textoOriginal; }
      }
    },

    // Visor de un archivo del Book: lo muestra a tamaño grande (imagen o PDF) en una
    // ventana por encima de todo, con un botón para descargarlo y otro para cerrar.
    //
    // El archivo se trae como blob y se muestra (y se descarga) desde una URL de objeto
    // (blob:), que es del mismo origen. Así se ve aunque la API esté en otro dominio —un
    // iframe o una imagen apuntando a la API cross-origin los bloquean X-Frame-Options y
    // CORP— y el botón de descargar puede forzar la bajada con el nombre correcto sin
    // abrir ninguna pestaña.
    async verArchivo(id, nombre, mime) {
      mime = mime || "";

      let blobUrl;
      try {
        const respuesta = await fetch(`${utils.urlArchivo(id, true)}`);
        if (!respuesta.ok) throw new Error();
        blobUrl = URL.createObjectURL(await respuesta.blob());
      } catch (e) {
        utils.mostrarAlerta("No se ha podido abrir el archivo", "error");
        return;
      }

      let visor;
      if (mime.startsWith("image/")) {
        visor = `<img src="${blobUrl}" alt="${utils.escapeHtml(nombre || "")}" class="visor-imagen">`;
      } else if (mime === "application/pdf") {
        visor = `<iframe src="${blobUrl}" title="${utils.escapeHtml(nombre || "")}" class="visor-iframe"></iframe>`;
      } else {
        visor = `<div class="visor-sin-preview">Este archivo no se puede previsualizar. Descárgalo para verlo.</div>`;
      }

      const overlay = document.createElement("div");
      overlay.className = "visor-archivo";
      overlay.innerHTML = `
        <div class="visor-barra">
          <span class="visor-nombre">${utils.escapeHtml(nombre || "Archivo")}</span>
          <span class="visor-acciones">
            <a class="btn-primary btn-small" href="${blobUrl}" download="${utils.escapeHtml(nombre || "archivo")}">${ico('download-simple')} Descargar</a>
            <button data-tooltip="Cerrar" type="button" class="btn-outline btn-small" data-cerrar>${ico('x')} Cerrar</button>
          </span>
        </div>
        <div class="visor-contenido">${visor}</div>`;

      const cerrar = () => {
        overlay.remove();
        URL.revokeObjectURL(blobUrl);
        document.removeEventListener("keydown", alPulsarTecla);
      };
      const alPulsarTecla = (e) => { if (e.key === "Escape") cerrar(); };

      overlay.querySelector("[data-cerrar]").addEventListener("click", cerrar);
      // Cerrar también al pinchar fuera del contenido
      overlay.addEventListener("click", (e) => { if (e.target === overlay) cerrar(); });
      document.addEventListener("keydown", alPulsarTecla);

      document.body.appendChild(overlay);
    },

    // Los archivos del "Book" de un dentista. Cada uno se abre en un visor (imagen o
    // PDF) con botones de descargar y cerrar. Se abre en el mismo modal de detalle.
    async verBook(id, nombre, encima = false) {
      try {
        const archivos = await utils.request(`/archivos/usuario/${id}`);
        const book = (archivos || []).filter(a => a.tipo === "portfolio");

        let html = `<div class="perfil-dentista"><div class="info-section"><h4>${ico('book-open')} Book</h4>`;
        if (!book.length) {
          html += `<p style="color:var(--gray-500);">Este dentista aún no ha subido su Book.</p>`;
        } else {
          // Atajo opcional: todo de una vez. Debajo siguen los archivos uno a uno.
          html += `<div style="margin-bottom:1rem;">
            <button data-tooltip="Descargar todos los archivos del Book" class="btn-primary" onclick="app.perfiles.descargarBookCompleto(${id}, '${utils.escapeHtml((nombre || 'dentista').replace(/'/g, "\\'"))}', this)">${ico('download-simple')} Descargar todo el Book (${book.length})</button>
          </div>`;

          // Cada fichero se abre en un visor (imagen o PDF a tamaño grande), con sus
          // botones de descargar y cerrar. `argJs` deja el texto seguro para el onclick.
          const argJs = utils.argJs;
          const abrir = a => `app.perfiles.verArchivo(${a.id}, '${argJs(a.nombre_archivo)}', '${argJs(a.mime_type || "")}')`;

          const imagenes = book.filter(a => (a.mime_type || "").startsWith("image/"));
          const otros = book.filter(a => !(a.mime_type || "").startsWith("image/"));

          if (imagenes.length) {
            html += `<div class="fotos-gallery">` + imagenes.map(a => `
              <div class="foto-item" style="cursor:pointer;" onclick="${abrir(a)}" title="Ver ${utils.escapeHtml(a.nombre_archivo)}">
                <img src="${utils.urlArchivo(a.id, true)}" alt="${utils.escapeHtml(a.nombre_archivo)}" loading="lazy">
              </div>`).join("") + `</div>`;
          }
          if (otros.length) {
            html += otros.map(a => `
              <div class="book-fichero" onclick="${abrir(a)}" title="Ver ${utils.escapeHtml(a.nombre_archivo)}">
                <span class="book-fichero-icono">${(a.mime_type || "") === "application/pdf" ? ico('file-text') : ico('paperclip')}</span>
                <span class="book-fichero-texto">
                  <span class="book-fichero-nombre">${utils.escapeHtml(a.nombre_archivo)}</span>
                  <span class="book-fichero-meta">${a.tamanyo ? utils.formatearTamanyo(a.tamanyo) : ""}</span>
                </span>
                <span class="book-fichero-ver">${ico('eye')} Ver</span>
              </div>`).join("");
          }
        }
        html += `</div></div>`;

        document.getElementById("detalleTitle").textContent = `Book de ${nombre || "este dentista"}`;
        document.getElementById("detalleBody").innerHTML = html;
        app.modal.mostrarDetalle(encima);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Formatea un "YYYY-MM" (input tipo month) como "MM/YYYY"; deja el resto tal cual
    formatearMes(valor) {
      if (!valor) return "";
      const m = String(valor).match(/^(\d{4})-(\d{2})/);
      return m ? `${m[2]}/${m[1]}` : String(valor);
    },

    rangoFechas(inicio, fin, actual) {
      const desde = this.formatearMes(inicio);
      const hasta = actual ? "Actualidad" : this.formatearMes(fin);
      if (desde && hasta) return `${desde} — ${hasta}`;
      return desde || hasta || "";
    },

    // Arriba de la ficha: quién es, dónde está y qué valoración tiene
    cabeceraFicha(u, id, lugar, resumen) {
      return `<div class="tarjeta-cabecera ficha-cabecera">
        ${utils.avatarTarjetaHtml(u.foto_id, u.tipo)}
        <div>
          <h3>${utils.escapeHtml(u.nombre)}</h3>
          <p class="tarjeta-lugar">${u.tipo === "clinica" ? "Clínica" : "Dentista"}${lugar ? ` · ${utils.escapeHtml(lugar)}` : ""}</p>
          <div class="ficha-valoracion">${ico('star')} ${app.resenyas.resumenHtml(resumen, id, u.nombre)}</div>
        </div>
      </div>`;
    },

    // Abajo de la ficha: escribirle (y, si es dentista, su CV). En la propia, nada.
    accionesFicha(u, id) {
      if (!estadoApp.usuario || Number(id) === Number(estadoApp.usuario.id)) return "";
      const arg = utils.argJs(u.nombre);
      return `<div class="modal-acciones"><div class="tarjeta-acciones">
        <button class="btn-primary" onclick="app.perfiles.iniciarChat(${Number(id)}, '${arg}')">${ico('chat-circle-dots')} Iniciar chat</button>
        ${u.tipo === "clinica" ? "" : `<button data-tooltip="Descargar el CV de este dentista en PDF" class="btn-outline" onclick="app.perfiles.descargarCvUsuario(${Number(id)}, '${arg}')">${ico('file-text')} Descargar CV</button>`}
        ${utils.botonIcono("envelope-simple", "Enviar un correo", `app.perfiles.contactar(${Number(id)}, '${arg}', '${u.tipo}')`)}
      </div></div>`;
    },

    // Fila de badges de especialidades, o un aviso si no hay
    bloqueEspecialidades(u, esClinica) {
      if (!(u.especialidades || []).length) {
        return `<p style="margin:.3rem 0;color:var(--gray-500);">${esClinica ? "Especialidades no indicadas" : "Sin especialidades indicadas"}</p>`;
      }
      return `<div class="badges" style="margin-top:.4rem;">${u.especialidades.map(e => this.chipEspecialidad(e, esClinica)).join("")}</div>`;
    },

    // Ficha pública del dentista: datos personales (profesionales) + trayectoria,
    // en secciones con estilo para que no se vea vacía aunque falten campos.
    async fichaDentista(u, id) {
      let tray = { experiencia: [], formacion: [], idiomas: [], certificaciones: [] };
      try { tray = await utils.request(`/usuarios/${id}/trayectoria`); } catch (e) { /* sin trayectoria */ }
      const resumen = await app.resenyas.cargarResumen(id);
      // El Book que el dentista tenga subido en su perfil (el CV ya no se sube: se
      // genera al vuelo desde "Mis datos" y "Trayectoria", ver descargarCvUsuario).
      let book = [];
      try {
        const archivos = await utils.request(`/archivos/usuario/${id}`);
        book = (archivos || []).filter(a => a.tipo === "portfolio");
      } catch (e) { /* sin archivos */ }
      // Disponibilidad: próximos días sueltos (suplencias) y días de la semana
      // recurrentes (colaboraciones), tal cual los marcó el propio dentista.
      let disp = { dias: [], dias_semana: [] };
      try { disp = await utils.request(`/usuarios/${id}/disponibilidad-publica`); } catch (e) { /* sin disponibilidad */ }

      const ciudadLabel = utils.ciudadConProvincia(u.ciudad, u.provincia) || "No indicada";
      const argJs = utils.argJs;

      let html = `<div class="ficha perfil-dentista">`;

      // Los mismos datos que el dentista rellena en "Mis datos"
      html += `${this.cabeceraFicha(u, id, ciudadLabel, resumen)}
        <dl class="datos">
          ${u.anyos_experiencia !== null && u.anyos_experiencia !== undefined ? `<div><dt>${ico('graduation-cap')} Experiencia</dt><dd>${u.anyos_experiencia} años</dd></div>` : ""}
          <div><dt>${ico('calendar-dots')} En DentalJobs desde</dt><dd>${utils.formatearFecha(u.creado_en)}</dd></div>
        </dl>
        <div class="info-section"><h4>${ico('tooth')} Especialidades</h4>${this.bloqueEspecialidades(u, false)}</div>
        <div class="info-section"><h4>${ico('user-circle')} Sobre mí</h4>
          <p>${u.descripcion ? utils.escapeHtml(u.descripcion) : `<span class="ayuda">Este dentista aún no ha añadido una descripción.</span>`}</p>
        </div>`;

      // Apartado "Trayectoria": experiencia, formación, idiomas y certificaciones,
      // como sub-bloques dentro de una única sección.
      const hayTray = (tray.experiencia || []).length || (tray.formacion || []).length || (tray.idiomas || []).length || (tray.certificaciones || []).length;
      html += `<div class="info-section"><h4>${ico('compass')} Trayectoria</h4>`;
      if (!hayTray) {
        html += `<p class="ayuda">Este dentista aún no ha añadido experiencia, formación ni idiomas.</p>`;
      } else {
        if ((tray.experiencia || []).length) {
          html += `<h5>${ico('briefcase')} Experiencia</h5>` +
            tray.experiencia.map(e => {
              const fechas = this.rangoFechas(e.fecha_inicio, e.fecha_fin, e.actual);
              return `<div style="margin-bottom:.7rem;"><strong>${utils.escapeHtml(e.especialidad || "")}</strong>${e.lugar ? " · " + utils.escapeHtml(e.lugar) : ""}${fechas ? `<div style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);">${fechas}</div>` : ""}${e.descripcion ? `<div style="color:var(--gray-600);font-size:max(var(--letra-s), .9rem);margin-top:.15rem;">${utils.escapeHtml(e.descripcion)}</div>` : ""}</div>`;
            }).join("");
        }
        if ((tray.formacion || []).length) {
          html += `<h5>${ico('graduation-cap')} Formación</h5>` +
            tray.formacion.map(f => `<div style="margin-bottom:.3rem;">${utils.escapeHtml([f.titulo, f.centro].filter(Boolean).join(" · ") + (f.anyo ? ` (${f.anyo})` : ""))}</div>`).join("");
        }
        if ((tray.idiomas || []).length) {
          html += `<h5>${ico('translate')} Idiomas</h5><div class="badges">` +
            tray.idiomas.map(i => `<span class="badge">${utils.escapeHtml(i.idioma)} · ${utils.escapeHtml(i.nivel)}</span>`).join("") + `</div>`;
        }
        if ((tray.certificaciones || []).length) {
          html += `<h5>${ico('certificate')} Certificaciones</h5><div class="badges">` +
            tray.certificaciones.map(c => `<span class="badge">${utils.escapeHtml(c)}</span>`).join("") + `</div>`;
        }
      }
      html += `</div>`;

      // Apartado "Disponibilidad": próximos días sueltos (suplencias) y días de la
      // semana recurrentes (colaboraciones), cada uno como badges.
      const hayDisp = (disp.dias || []).length || (disp.dias_semana || []).length || disp.disponible_desde || disp.jornada_pref;
      html += `<div class="info-section"><h4>${ico('calendar-dots')} Disponibilidad</h4>`;
      // Disponibilidad general (la misma que en su tarjeta): desde cuándo y qué jornada
      const general = [this.textoDesde(disp.disponible_desde), disp.jornada_pref ? `[[clock]] ${this.JORNADAS[disp.jornada_pref] || ""}` : ""].filter(Boolean);
      if (general.length) html += `<div class="badges" style="gap:.3rem;margin-bottom:.4rem;">${this.chipsHtml(general)}</div>`;
      if (!hayDisp) {
        // "Aún no ha marcado" sería falso si tenía días para suplencias pero ya
        // pasaron: se distingue de "nunca ha marcado nada" para no confundir.
        html += disp.dias_caducados
          ? `<p class="ayuda">Este dentista marcó días disponibles para suplencias, pero ya han pasado. No tiene días próximos ni disponibilidad semanal para colaboraciones.</p>`
          : `<p class="ayuda">Este dentista aún no ha marcado disponibilidad.</p>`;
      } else {
        if ((disp.dias || []).length) {
          html += `<h5>Próximos días para suplencias</h5>
            <div class="badges" style="gap:.3rem;">${disp.dias.map(f => `<span class="badge">${utils.escapeHtml(utils.formatearDia(f))}</span>`).join("")}</div>`;
        }
        if ((disp.dias_semana || []).length) {
          html += `<h5>Semana para colaboraciones</h5>
            <div class="badges" style="gap:.3rem;">${disp.dias_semana.map(d => `<span class="badge">${utils.escapeHtml(utils.formatearDiaSemana(d))}</span>`).join("")}</div>`;
        }
      }
      html += `</div>`;

      html += this.seccionPublicaciones(u);

      // Apartado "Book": mismas fotos/ficheros que en el modal dedicado, pero
      // embebidos aquí para no obligar a abrir otra ventana.
      html += `<div class="info-section"><h4>${ico('book-open')} Book</h4>`;
      if (!book.length) {
        html += `<p class="ayuda">Este dentista aún no ha subido su Book.</p>`;
      } else {
        const abrir = a => `app.perfiles.verArchivo(${a.id}, '${argJs(a.nombre_archivo)}', '${argJs(a.mime_type || "")}')`;
        html += `<div style="margin-bottom:1rem;">
          <button data-tooltip="Descargar todos los archivos del Book" class="btn-primary" onclick="app.perfiles.descargarBookCompleto(${id}, '${argJs(u.nombre)}', this)">${ico('download-simple')} Descargar todo el Book (${book.length})</button>
        </div>`;
        const imagenes = book.filter(a => (a.mime_type || "").startsWith("image/"));
        const otros = book.filter(a => !(a.mime_type || "").startsWith("image/"));
        if (imagenes.length) {
          html += `<div class="fotos-gallery">` + imagenes.map(a => `
            <div class="foto-item" style="cursor:pointer;" onclick="${abrir(a)}" title="Ver ${utils.escapeHtml(a.nombre_archivo)}">
              <img src="${utils.urlArchivo(a.id, true)}" alt="${utils.escapeHtml(a.nombre_archivo)}" loading="lazy">
            </div>`).join("") + `</div>`;
        }
        if (otros.length) {
          html += otros.map(a => `
            <div class="book-fichero" onclick="${abrir(a)}" title="Ver ${utils.escapeHtml(a.nombre_archivo)}">
              <span class="book-fichero-icono">${(a.mime_type || "") === "application/pdf" ? ico('file-text') : ico('paperclip')}</span>
              <span class="book-fichero-texto">
                <span class="book-fichero-nombre">${utils.escapeHtml(a.nombre_archivo)}</span>
                <span class="book-fichero-meta">${a.tamanyo ? utils.formatearTamanyo(a.tamanyo) : ""}</span>
              </span>
              <span class="book-fichero-ver">${ico('eye')} Ver</span>
            </div>`).join("");
        }
      }
      html += `</div>`;

      html += `</div>${this.accionesFicha(u, id)}`;
      return html;
    },

    // Descarga el CV en PDF de otro dentista, generado por el backend a partir de su
    // perfil (fetch con token → blob, igual que app.perfil.descargarCvPdf con el propio).
    async descargarCvUsuario(id, nombre) {
      try {
        const response = await fetch(`${API}/usuarios/${id}/cv.pdf`, {
          headers: { Authorization: `Bearer ${estadoApp.token}` }
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "Error al generar el CV");
        }
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        const enlace = document.createElement("a");
        enlace.href = url;
        enlace.download = `CV-${(nombre || 'dentista').replace(/\s+/g, '-')}.pdf`;
        document.body.appendChild(enlace);
        enlace.click();
        enlace.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Ficha pública de la clínica: sus datos (sin duplicar los que ya están en la
    // Sede) más valoraciones, fotos y la Sede completa, en secciones con estilo.
    async fichaClinica(u, id) {
      const sedes = u.sedes || [];
      const ciudadLabel = utils.ciudadConProvincia(u.ciudad, u.provincia);
      const resumen = await app.resenyas.cargarResumen(id);
      let fotos = [];
      try {
        const archivos = await utils.request(`/archivos/usuario/${id}`);
        fotos = (archivos || []).filter(a => a.tipo === "foto");
      } catch (e) { /* sin fotos */ }

      let html = `<div class="ficha perfil-dentista">`;
      html += `${this.cabeceraFicha(u, id, sedes.length ? sedes.map(x => x.ciudad).filter((c, n, l) => c && l.indexOf(c) === n).join(", ") : ciudadLabel, resumen)}
        <dl class="datos"><div><dt>${ico('calendar-dots')} En DentalJobs desde</dt><dd>${utils.formatearFecha(u.creado_en)}</dd></div></dl>
        <div class="info-section"><h4>${ico('tooth')} Especialidades</h4>${this.bloqueEspecialidades(u, true)}</div>`;

      html += this.seccionPublicaciones(u);

      html += `<div class="info-section"><h4>${ico('hospital')} Sobre la clínica</h4><p>${u.descripcion ? utils.escapeHtml(u.descripcion) : `<span class="ayuda">Esta clínica aún no ha añadido una descripción.</span>`}</p></div>`;

      if (fotos.length) {
        html += `<div class="info-section"><h4>${ico('camera')} Fotos de la clínica</h4>
          <div class="fotos-gallery">${fotos.map(f => `<div class="foto-item"><img src="${utils.urlArchivo(f.id)}" alt="Foto de la clínica" loading="lazy"></div>`).join("")}</div>
        </div>`;
      }

      // El equipamiento es de la clínica entera, así que se muestra una sola vez y
      // no repetido en cada sede
      if ((u.equipamiento || []).length) {
        html += `<div class="info-section"><h4>${ico('microscope')} Equipamiento</h4>
          <div class="badges">${u.equipamiento.map(e => `<span class="badge">${utils.escapeHtml(e)}</span>`).join("")}</div>
        </div>`;
      }

      if (sedes.length) {
        html += `<div class="info-section"><h4>${ico('map-pin')} ${sedes.length > 1 ? `Sedes (${sedes.length})` : "Sede"}</h4>`;
        html += sedes.map(s => {
          const cpCiudad = [s.codigo_postal, s.ciudad].filter(Boolean).join(" ");
          const localizacion = [cpCiudad, s.provincia].filter(Boolean).join(", ");
          const lineas = [];
          if (s.direccion) lineas.push(`${ico('map-pin')} ${utils.escapeHtml(s.direccion)}`);
          if (localizacion) lineas.push(utils.escapeHtml(localizacion));
          if (s.telefono) lineas.push(`${ico('phone')} ${utils.escapeHtml(s.telefono)}`);
          return `<div class="ficha-sede">
                    <strong>${utils.escapeHtml(s.nombre || s.ciudad)}</strong>
                    ${lineas.length ? `<div style="color:var(--gray-600);margin-top:.2rem;line-height:1.6;">${lineas.join("<br>")}</div>` : ""}
                  </div>`;
        }).join("");
        html += `</div>`;
      } else {
        html += `<div class="info-section"><p class="ayuda">Esta clínica aún no ha publicado sus sedes.</p></div>`;
      }
      html += `</div>${this.accionesFicha(u, id)}`;
      return html;
    }
  },

  // ============================================
  // Módulo: Exportar datos
  // ============================================

  exportar: {
    // Vistas exportables. `conFiltros` indica si envían los filtros del listado (las
    // "mías" y las de seguimiento se muestran sin filtros, así que tampoco los envían).
    // `etiqueta` describe lo que exporta el botón; puede depender del tipo de usuario.
    VISTAS: {
      "publicaciones": {
        conFiltros: true,
        etiqueta: () => (estadoApp.tipoUsuario === "clinica" ? "Solicitudes de dentistas" : "Ofertas de clínicas")
      },
      "perfiles": {
        conFiltros: true,
        etiqueta: () => (estadoApp.tipoUsuario === "clinica" ? "Dentistas" : "Perfiles de clínicas")
      },
      // Las suplencias de una clínica son dentistas con días marcados (sin contacto)
      "suplencias": { conFiltros: true, etiqueta: () => (estadoApp.tipoUsuario === "clinica" ? "Suplencias: dentistas con días" : "Suplencias") },
      "colaboraciones": { conFiltros: true, etiqueta: () => "Colaboraciones" },
      "mis-publicaciones": { conFiltros: false, etiqueta: () => `Mis ${utils.nombrePropias(true)}` },
      "mis-postulaciones": { conFiltros: false, etiqueta: () => "Mis Postulaciones" }
    },

    // Muestra u oculta el botón de exportar según la vista visible y ajusta su texto
    // para dejar claro qué se va a descargar.
    actualizarBoton() {
      const btn = document.getElementById("btnExportarCsv");
      if (!btn) return;
      const config = this.VISTAS[estadoApp.vistaActual];
      btn.style.display = config ? "" : "none";
      if (config) btn.querySelector("span").textContent = `Descargar «${config.etiqueta()}» (CSV)`;
    },

    // Reúne los filtros del listado tal como los envía app.publicaciones.cargar(), para
    // que el CSV traiga exactamente las filas que se están viendo.
    filtrosQuery() {
      const params = new URLSearchParams();
      // En las búsquedas reducidas la ciudad sale del desplegable, no del campo de texto
      const campos = {
        q: "filterQ", ciudad: "filterCiudadLista", especialidad: "filterEspecialidad",
        contrato: "filterContrato", jornada: "filterJornada", equipamiento: "filterEquipamiento",
        certificacion: "filterCertificacion", retribucion: "filterRetribucion",
        salarioMin: "filterSalarioMin", experienciaMin: "filterExperienciaMin",
        // Solo tiene valor en "Publicaciones de clínicas" del dentista, para acotar a
        // un único tipo la exportación de la vista combinada oferta+suplencia+colaboración
        tipo: "filterTipoPublicacionesClinica"
      };
      for (const [clave, id] of Object.entries(campos)) {
        const el = document.getElementById(id);
        if (el && el.value) params.set(clave, el.value);
      }
      // El radio solo tiene sentido acompañando a una ciudad
      const radio = document.getElementById("filterRadio")?.value || "";
      if (radio && params.get("ciudad")) params.set("radioKm", radio);
      const incorporacion = app.filtros.fechaIncorporacion();
      if (incorporacion) params.set("incorporacion", incorporacion);
      // Los de cada apartado: días (suplencias), día de la semana y turno (colaboraciones)
      const dias = app.filtros.diasElegidos();
      if (estadoApp.filtros.verSuplencias && dias.length) params.set("fechas", dias.join(","));
      for (const [clave, id] of [["diaSemana", "filterDiaSemana"], ["turno", "filterTurno"]]) {
        const v = document.getElementById(id)?.value;
        if (estadoApp.filtros.verColaboraciones && v) params.set(clave, v);
      }
      return params;
    },

    // Descarga el CSV de la vista actualmente visible
    async vistaActual() {
      const vista = estadoApp.vistaActual;
      const config = this.VISTAS[vista];
      if (!config) return;

      const params = config.conFiltros ? this.filtrosQuery() : new URLSearchParams();
      const cadena = params.toString();
      const url = `${API}/exportar/${vista}.csv${cadena ? `?${cadena}` : ""}`;

      try {
        const response = await fetch(url, {
          headers: { Authorization: `Bearer ${estadoApp.token}` }
        });
        if (!response.ok) {
          const data = await response.json().catch(() => ({}));
          throw new Error(data.error || "Error al exportar");
        }

        const blob = await response.blob();
        const objUrl = URL.createObjectURL(blob);
        const enlace = document.createElement("a");
        enlace.href = objUrl;
        enlace.download = `${vista}-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(enlace);
        enlace.click();
        enlace.remove();
        URL.revokeObjectURL(objUrl);
        utils.mostrarAlerta("CSV descargado", "success");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Kanban de postulaciones
  // ============================================

  kanban: {
    async render() {
      const container = document.getElementById("publicacionesContainer");

      try {
        const data = await utils.request("/candidaturas/mis-postulaciones");
        const candidaturas = data.candidaturas || [];

        if (candidaturas.length === 0) {
          container.innerHTML = utils.vacioHtml("clipboard-text", "No tienes postulaciones", `Cuando te postules a una ${utils.nombreAjenas()} aparecerá aquí su seguimiento.`,
            `<button class="btn-primary" onclick="app.navegacion.buscar()">${ico("magnifying-glass")} Buscar ${utils.nombreAjenas(true)}</button>`);
          return;
        }

        const columnas = [
          { estado: 'pendiente', titulo: `${ico('hourglass-medium')} Pendientes`, color: 'var(--estado-pendiente)' },
          { estado: 'vista', titulo: `${ico('eye')} CV visto`, color: 'var(--estado-vista)' },
          { estado: 'en_proceso', titulo: `${ico('arrows-clockwise')} En proceso`, color: 'var(--primary)' },
          { estado: 'entrevista', titulo: `${ico('calendar-dots')} Entrevista`, color: 'var(--estado-entrevista)' },
          { estado: 'aceptada', titulo: `${ico('check-circle')} Aceptadas`, color: 'var(--success)' },
          { estado: 'rechazada', titulo: `${ico('x-circle')} Rechazadas`, color: 'var(--danger)' },
          { estado: 'sin_respuesta', titulo: `${ico('hourglass-medium')} Sin respuesta`, color: 'var(--gray-500)' }
        ];

        container.innerHTML = `
          <div class="kanban-board">
            ${columnas.filter(col => col.estado !== 'sin_respuesta' || candidaturas.some(c => c.estado === 'sin_respuesta')).map(col => {
              const items = candidaturas.filter(c => c.estado === col.estado);
              return `
                <div class="kanban-col">
                  <div class="kanban-col-header" style="border-top: 4px solid ${col.color};">
                    <span>${col.titulo}</span>
                    <span class="kanban-col-contador" style="background: ${col.color};">${items.length}</span>
                  </div>
                  <div class="kanban-col-body">
                    ${items.length === 0
                      ? `<p class="kanban-vacio">Nada por aquí</p>`
                      : items.map(c => this.tarjetaHtml(c, col.color)).join('')}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    tarjetaHtml(c, color) {
      const destinatario = c.publicacion_tipo === 'oferta' ? 'clínica' : 'dentista';
      const nombreEsc = utils.escapeHtml((c.empresa_nombre || `esta ${destinatario}`).replace(/'/g, "\\'"));
      const tipoContacto = estadoApp.tipoUsuario === 'dentista' ? 'clinica' : 'dentista';
      const contactoBtns = c.empresa_usuario_id ? `
            <button data-tooltip="Enviar un correo con tu mensaje" class="btn-small btn-secondary" onclick="app.perfiles.contactar(${c.empresa_usuario_id}, '${nombreEsc}', '${tipoContacto}')">${ico('envelope-simple')} Enviar Mail</button>
            <button class="btn-small btn-outline" onclick="app.perfiles.iniciarChat(${c.empresa_usuario_id}, '${nombreEsc}')" data-tooltip="Empezar a chatear">${ico('chat-circle-dots')} Iniciar chat</button>` : '';
      return `
        <div id="candidatura-${c.id}" class="kanban-tarjeta" style="border-left: 3px solid ${color};">
          <strong>${utils.escapeHtml(c.empresa_nombre || utils.capitalizar(utils.nombreAjenas()))}</strong>
          <p class="kanban-tarjeta-detalle">${ico('map-pin')} ${utils.escapeHtml(c.ciudad || '')}</p>
          ${c.salario ? `<p class="kanban-tarjeta-detalle">${ico('currency-eur')} ${utils.escapeHtml(c.salario)}</p>` : ''}
          ${c.contrato || c.jornada ? `<p class="kanban-tarjeta-detalle">${ico('clipboard-text')} ${utils.escapeHtml([c.contrato, c.jornada].filter(Boolean).join(' · '))}</p>` : ''}
          <p class="kanban-tarjeta-fecha">Postulada el ${utils.formatearFecha(c.creado_en)}</p>
          ${c.cubierta_en ? `<p class="kanban-tarjeta-cubierta">${c.estado === "aceptada" ? `${ico('confetti')} Te eligieron para esta plaza` : `${ico('check-circle')} Plaza cubierta: ya no está abierta`}</p>` : ""}
          <div class="kanban-tarjeta-acciones">
            ${c.cubierta_en ? "" : `<button data-tooltip="Ver la ${utils.nombreAlVer(c.publicacion_tipo, (estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica"))} a la que te postulaste" class="btn-small btn-outline" onclick="app.stats.abrirPublicacionDePostulacion(${c.publicacion_id})">Ver ${utils.nombreAlVer(c.publicacion_tipo, (estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica"))}</button>`}
            ${contactoBtns}
            ${c.estado === 'aceptada' ? `<button data-tooltip="Dejar una valoración" class="btn-small" style="background: var(--warning); color: var(--dark); border: none; border-radius: 4px; padding: 0.35rem 0.7rem; cursor: pointer;" onclick="app.resenyas.abrirFormulario(${c.id}, '${utils.argJs(c.empresa_nombre || `la ${destinatario}`)}')">${ico('star')} Valorar</button>` : ''}
            <button data-tooltip="Retirar esta postulación" class="btn-small" style="background: var(--danger); color: white; border: none; border-radius: 4px; padding: 0.35rem 0.7rem; cursor: pointer;" onclick="app.candidaturas.retirarPostulacion(${c.id})">${ico('trash')} Retirar</button>
          </div>
        </div>
      `;
    }
  },

  // ============================================
  // Módulo: Trayectoria profesional
  // ============================================

  trayectoria: {
    async cargar() {
      if (!estadoApp.usuario) return;
      try {
        await this.cargarEspecialidades();
        const data = await utils.request(`/usuarios/${estadoApp.usuario.id}/trayectoria`);
        this.renderExperiencia(data.experiencia || []);
        this.renderFormacion(data.formacion || []);
        this.renderIdiomas(data.idiomas || []);
      } catch (error) {
        console.error("Error al cargar trayectoria:", error);
      }
    },

    // Rellena el desplegable de especialidad del formulario de experiencia con el
    // catálogo. Se conserva la opción vacía inicial (especialidad opcional).
    async cargarEspecialidades() {
      const select = document.getElementById("expEspecialidad");
      if (!select || select.dataset.cargado) return;
      const especialidades = await utils.requestOpcional("/especialidades");
      (especialidades || []).forEach(e => {
        const opt = document.createElement("option");
        opt.value = e.nombre;
        opt.textContent = e.nombre;
        select.appendChild(opt);
      });
      select.dataset.cargado = "1";
    },

    renderExperiencia(lista) {
      const contenedor = document.getElementById("trayectoriaExperienciaLista");
      if (!contenedor) return;
      if (lista.length === 0) {
        contenedor.innerHTML = `<p style="color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);">Aún no has añadido experiencia laboral.</p>`;
        return;
      }
      contenedor.innerHTML = lista.map(e => `
        <div style="background: var(--primary-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1rem; margin-bottom: 0.75rem; display: flex; justify-content: space-between; gap: 1rem;">
          <div>
            <strong style="color: var(--primary-dark);">${utils.escapeHtml(e.especialidad || "")}</strong>${e.lugar ? ` · ${utils.escapeHtml(e.lugar)}` : ''}
            <p style="margin: 0.2rem 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-500);">${utils.escapeHtml(app.perfiles.rangoFechas(e.fecha_inicio, e.fecha_fin, e.actual))}</p>
            ${e.descripcion ? `<p style="margin: 0.3rem 0 0 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-700); white-space: pre-wrap;">${utils.escapeHtml(e.descripcion)}</p>` : ''}
          </div>
          <button data-tooltip="Eliminar esta experiencia" class="btn-text btn-small" onclick="app.trayectoria.eliminarExperiencia(${e.id})" style="white-space: nowrap;">Eliminar</button>
        </div>
      `).join('');
    },

    renderFormacion(lista) {
      const contenedor = document.getElementById("trayectoriaFormacionLista");
      if (!contenedor) return;
      if (lista.length === 0) {
        contenedor.innerHTML = `<p style="color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);">Aún no has añadido formación.</p>`;
        return;
      }
      contenedor.innerHTML = lista.map(f => `
        <div style="background: var(--primary-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1rem; margin-bottom: 0.75rem; display: flex; justify-content: space-between; gap: 1rem;">
          <div>
            <strong style="color: var(--primary-dark);">${utils.escapeHtml(f.titulo)}</strong>
            <p style="margin: 0.2rem 0; font-size: max(var(--letra-xs), 0.85rem); color: var(--gray-500);">${[f.centro, f.anyo].filter(Boolean).map(x => utils.escapeHtml(x)).join(' · ')}</p>
          </div>
          <button data-tooltip="Eliminar esta formación" class="btn-text btn-small" onclick="app.trayectoria.eliminarFormacion(${f.id})" style="white-space: nowrap;">Eliminar</button>
        </div>
      `).join('');
    },

    renderIdiomas(lista) {
      const contenedor = document.getElementById("trayectoriaIdiomasLista");
      if (!contenedor) return;
      if (lista.length === 0) {
        contenedor.innerHTML = `<p style="color: var(--gray-500); font-size: max(var(--letra-s), 0.9rem);">Aún no has añadido idiomas.</p>`;
        return;
      }
      contenedor.innerHTML = `<div style="display: flex; gap: 0.5rem; flex-wrap: wrap;">` + lista.map(i => `
        <span style="background: var(--primary-50); color: var(--primary-dark); padding: 0.4rem 0.8rem; border-radius: 999px; font-size: max(var(--letra-xs), 0.85rem); display: inline-flex; align-items: center; gap: 0.5rem;">
          ${utils.escapeHtml(i.idioma)} · ${utils.escapeHtml(i.nivel)}
          <button data-tooltip="Eliminar este idioma" onclick="app.trayectoria.eliminarIdioma(${i.id})" style="background: none; border: none; cursor: pointer; color: var(--estado-vista); font-weight: bold; padding: 0;">${ico('x')}</button>
        </span>
      `).join('') + `</div>`;
    },

    async crearExperiencia() {
      const especialidad = document.getElementById("expEspecialidad").value;
      if (!especialidad) {
        utils.mostrarAlerta("Elige una especialidad", "error");
        return;
      }
      const datos = {
        especialidad,
        lugar: document.getElementById("expLugar").value || null,
        fecha_inicio: document.getElementById("expInicio").value || null,
        fecha_fin: document.getElementById("expFin").value || null,
        actual: document.getElementById("expActual").checked
      };
      datos.descripcion = document.getElementById("expDescripcion").value || null;
      if (!datos.actual && datos.fecha_inicio && datos.fecha_fin && datos.fecha_fin < datos.fecha_inicio) {
        utils.mostrarAlerta("La fecha de fin no puede ser anterior a la de inicio", "error");
        return;
      }

      try {
        await utils.request("/experiencia-laboral", { method: "POST", body: JSON.stringify(datos) });
        ["expEspecialidad", "expLugar", "expInicio", "expFin", "expDescripcion"].forEach(id => document.getElementById(id).value = "");
        document.getElementById("expActual").checked = false;
        document.getElementById("expFin").disabled = false;
        utils.mostrarAlerta("Experiencia añadida", "success");
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async eliminarExperiencia(id) {
      if (!await utils.confirmar("¿Eliminar esta experiencia?", "Eliminar")) return;
      try {
        await utils.request(`/experiencia-laboral/${id}`, { method: "DELETE" });
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async crearFormacion() {
      const datos = {
        titulo: document.getElementById("formTitulo").value,
        centro: document.getElementById("formCentro").value || null,
        anyo: document.getElementById("formAnyo").value || null
      };
      try {
        await utils.request("/formacion", { method: "POST", body: JSON.stringify(datos) });
        ["formTitulo", "formCentro", "formAnyo"].forEach(id => document.getElementById(id).value = "");
        utils.mostrarAlerta("Formación añadida", "success");
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async eliminarFormacion(id) {
      if (!await utils.confirmar("¿Eliminar esta formación?", "Eliminar")) return;
      try {
        await utils.request(`/formacion/${id}`, { method: "DELETE" });
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async crearIdioma() {
      const datos = {
        idioma: document.getElementById("idiomaNombre").value,
        nivel: document.getElementById("idiomaNivel").value
      };
      try {
        await utils.request("/idiomas", { method: "POST", body: JSON.stringify(datos) });
        document.getElementById("idiomaNombre").value = "";
        document.getElementById("idiomaNivel").value = "";
        utils.mostrarAlerta("Idioma añadido", "success");
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async eliminarIdioma(id) {
      try {
        await utils.request(`/idiomas/${id}`, { method: "DELETE" });
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    }
  },

  // ============================================
  // Módulo: Sedes
  // ============================================

  sedes: {
    lista: [],

    async cargar() {
      try {
        const data = await utils.request("/sedes");
        this.lista = data.sedes || [];
        this.renderLista();
        this.prepararFormulario();
      } catch (error) {
        console.error("Error al cargar sedes:", error);
      }
    },

    // Prepara el formulario de "Añadir sede": checkboxes de equipamiento + autocompletado de ciudad
    async prepararFormulario() {
      try { await app.catalogos.cargar(); } catch (e) { /* el catálogo ya puede estar cargado */ }
      app.ciudades.montar(
        document.getElementById("sedeCiudad"),
        document.getElementById("sedeProvincia"),
        document.getElementById("sedeProvinciaLabel")
      );
    },

    renderLista() {
      const contenedor = document.getElementById("sedesLista");
      if (!contenedor) return;

      if (this.lista.length === 0) {
        contenedor.innerHTML = `<p style="color: var(--gray-500); text-align: center;">Aún no has añadido ningún centro.</p>`;
        return;
      }

      contenedor.innerHTML = this.lista.map(s => {
        const ciudadLabel = utils.ciudadConProvincia(s.ciudad, s.provincia);
        // El nombre es opcional: sin él, el centro se identifica por su ciudad, y
        // entonces no se repite abajo (quedaría "Manresa / Manresa").
        const detalle = [
          s.nombre ? utils.escapeHtml(ciudadLabel) : "",
          s.direccion ? utils.escapeHtml(s.direccion) : ""
        ].filter(Boolean).join(" · ");
        const linea = `${detalle}${s.codigo_postal ? ` (${utils.escapeHtml(s.codigo_postal)})` : ""}`.trim();
        return `
        <div style="background: var(--primary-50); border: 1px solid var(--gray-200); border-radius: 8px; padding: 1rem; margin-bottom: 0.75rem; display: flex; justify-content: space-between; align-items: center; gap: 1rem;">
          <div>
            <strong style="color: var(--primary-dark);">${ico('hospital')} ${utils.escapeHtml(s.nombre || ciudadLabel)}</strong>
            ${linea ? `<p style="margin: 0.2rem 0 0 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('map-pin')} ${linea}</p>` : ''}
            ${s.telefono ? `<p style="margin: 0.2rem 0 0 0; font-size: max(var(--letra-s), 0.9rem); color: var(--gray-500);">${ico('phone')} ${utils.escapeHtml(s.telefono)}</p>` : ''}
          </div>
          <button data-tooltip="Eliminar esta sede" class="btn-outline btn-small" onclick="app.sedes.eliminar(${s.id})">Eliminar</button>
        </div>
      `;
      }).join('');
    },

    async crear() {
      const datos = {
        nombre: document.getElementById("sedeNombre").value,
        ciudad: document.getElementById("sedeCiudad").value,
        provincia: document.getElementById("sedeProvincia").value || null,
        direccion: document.getElementById("sedeDireccion").value || null,
        codigo_postal: document.getElementById("sedeCodigoPostal").value || null,
        telefono: document.getElementById("sedeTelefono").value || null
      };

      try {
        await utils.request("/sedes", {
          method: "POST",
          body: JSON.stringify(datos)
        });
        utils.mostrarAlerta("Sede añadida", "success");
        ["sedeNombre", "sedeCiudad", "sedeProvincia", "sedeDireccion", "sedeCodigoPostal", "sedeTelefono"].forEach(id => {
          const el = document.getElementById(id);
          if (el) el.value = "";
        });
        const lbl = document.getElementById("sedeProvinciaLabel");
        if (lbl) lbl.textContent = "";
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async eliminar(id) {
      if (!await utils.confirmar("¿Eliminar esta sede? Sus ofertas seguirán activas, pero sin sede asociada.", "Eliminar")) return;
      try {
        await utils.request(`/sedes/${id}`, { method: "DELETE" });
        utils.mostrarAlerta("Centro eliminado", "success");
        await this.cargar();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Rellena el selector de UBICACIÓN del formulario de oferta/suplencia. La ciudad
    // solo puede ser la principal de la clínica (la del perfil) o la de uno de sus
    // centros; nada de texto libre. De ahí se heredan ciudad, provincia y teléfono.
    // prefijo: 'oferta' o 'suplencia' (ambas comparten el mismo patrón de ids)
    async cargarEnSelector(prefijo = 'oferta') {
      const grupo = document.getElementById(`${prefijo}SedeGroup`);
      const select = document.getElementById(`${prefijo}Sede`);
      if (!grupo || !select) return;

      grupo.style.display = "block";
      const aviso = document.getElementById(`${prefijo}SinSedes`);
      const submitBtn = document.querySelector(`#tab-${prefijo} button[type="submit"]`);
      const preview = document.getElementById(`${prefijo}SedePreview`);

      // La empresa y el email de contacto salen del perfil (constantes, no dependen de la ubicación)
      const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val || ""; };
      setVal(`${prefijo}NombreContacto`, estadoApp.usuario?.nombre || "");
      setVal(`${prefijo}EmailContacto`, estadoApp.usuario?.email || "");

      try {
        const [perfil, data] = await Promise.all([
          utils.requestOpcional("/auth/mi-perfil"),
          utils.request("/sedes")
        ]);
        this.lista = data.sedes || [];
        this.perfilPublicar = perfil || {};

        // "Principal" = la ciudad del perfil de la clínica; solo se ofrece si existe. Desde que el
        // registro convierte la dirección del perfil en la primera sede, esa sede ES la principal:
        // se ofrece una sola vez, con la etiqueta "Principal", en vez de salir repetida.
        const opciones = [];
        const labelPerfil = utils.ciudadConProvincia(perfil?.ciudad, perfil?.provincia);
        const mismaDireccion = (s) => perfil && !s.nombre && s.ciudad === perfil.ciudad &&
          (s.direccion || "").trim().toLowerCase() === (perfil.direccion || "").trim().toLowerCase();
        const sedePrincipal = this.lista.find(mismaDireccion);
        if (perfil && perfil.ciudad && !sedePrincipal) {
          opciones.push(`<option value="principal">Principal · ${utils.escapeHtml(labelPerfil)}</option>`);
        }
        this.lista.forEach(s => {
          const label = s === sedePrincipal ? `Principal · ${labelPerfil}` : (s.nombre ? `${s.nombre} · ${s.ciudad}` : s.ciudad);
          opciones.push(`<option value="${s.id}">${utils.escapeHtml(label)}</option>`);
        });

        // Sin ciudad en el perfil y sin centros: no hay ninguna ubicación posible
        if (opciones.length === 0) {
          select.innerHTML = `<option value="">— Sin ubicación —</option>`;
          if (aviso) aviso.style.display = "block";
          if (submitBtn) submitBtn.disabled = true;
          if (preview) preview.innerHTML = "";
          return;
        }

        if (aviso) aviso.style.display = "none";
        if (submitBtn) submitBtn.disabled = false;
        select.innerHTML = `<option value="">Elige una ubicación…</option>` + opciones.join('');
        if (preview) preview.innerHTML = "";
      } catch (error) {
        console.error("Error al cargar ubicaciones:", error);
        grupo.style.display = "none";
      }
    },

    // Al elegir la ubicación, rellenar (solo lectura) ciudad y teléfono, y mostrar
    // una vista previa. La ubicación es "principal" (ciudad del perfil) o un centro.
    async aplicarAPublicacion(prefijo = 'oferta') {
      const val = document.getElementById(`${prefijo}Sede`).value;
      const preview = document.getElementById(`${prefijo}SedePreview`);
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ""; };
      const empresa = estadoApp.usuario?.nombre || "";

      if (!val) {
        setVal(`${prefijo}Ciudad`, "");
        setVal(`${prefijo}TelefonoContacto`, "");
        if (preview) preview.innerHTML = "";
        return;
      }

      // Datos según sea la principal (perfil) o un centro concreto
      let ciudadLabel, telefono, direccion = null;
      if (val === "principal") {
        const p = this.perfilPublicar || {};
        ciudadLabel = utils.ciudadConProvincia(p.ciudad, p.provincia);
        telefono = p.telefono || p.movil || "";
      } else {
        const sede = this.lista.find(s => String(s.id) === val);
        if (!sede) { if (preview) preview.innerHTML = ""; return; }
        ciudadLabel = utils.ciudadConProvincia(sede.ciudad, sede.provincia);
        telefono = sede.telefono || "";
        direccion = sede.direccion || null;
      }

      setVal(`${prefijo}Ciudad`, ciudadLabel);
      setVal(`${prefijo}TelefonoContacto`, telefono);

      const equipos = await app.catalogos.cargarEquipamientoClinica();
      if (preview) {
        preview.innerHTML = `
          <div style="background:var(--primary-50);border:1px solid var(--primary-200);border-radius:6px;padding:.75rem 1rem;font-size:max(var(--letra-s), .88rem);color:var(--primary-dark);">
            <div><strong>Empresa:</strong> ${utils.escapeHtml(empresa)}</div>
            <div><strong>Ciudad:</strong> ${utils.escapeHtml(ciudadLabel)}</div>
            ${direccion ? `<div><strong>Dirección:</strong> ${utils.escapeHtml(direccion)}</div>` : ""}
            ${telefono ? `<div><strong>Teléfono:</strong> ${utils.escapeHtml(telefono)}</div>` : ""}
            <div><strong>Equipamiento:</strong> ${equipos.length ? equipos.map(utils.escapeHtml).join(", ") : "ninguno"}</div>
            <div style="margin-top:.3rem;color:var(--primary-dark);">Estos datos se toman de la ubicación y de tu perfil; no son editables aquí.</div>
          </div>`;
      }
    }
  },

  // ============================================
  // Módulo: Invitaciones
  // ============================================

  // Cada uno comparte su enlace como quiera: la app solo prepara el mensaje
  invitaciones: {
    enlace: null,

    async abrir() {
      try {
        const { codigo, registradas } = await utils.request("/invitaciones/mia");
        this.enlace = `${window.location.origin + window.location.pathname}#invitacion=${codigo}`;
        // Lo más habitual: invitar a la otra parte
        document.getElementById("invitarA").value = estadoApp.tipoUsuario === "clinica" ? "dentista" : "clinica";
        this.escribirMensaje();
        const cuantas = document.getElementById("invitarRegistradas");
        cuantas.hidden = !registradas;
        cuantas.textContent = registradas === 1 ? "Ya se ha registrado 1 persona con tu enlace." : `Ya se han registrado ${registradas} personas con tu enlace.`;
        document.getElementById("modalInvitar").classList.add("active");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    escribirMensaje() {
      const a = document.getElementById("invitarA").value;
      const texto = a === "clinica"
        ? "Hola, te invito a DentalJobs, una web de empleo solo para odontología. Podéis publicar ofertas, suplencias y colaboraciones y ver dentistas de vuestra zona. Registrarse es gratis:"
        : "Hola, te invito a DentalJobs, una web de empleo solo para odontología. Puedes ver ofertas, suplencias y colaboraciones de clínicas y recibir avisos de tu zona. Registrarse es gratis:";
      document.getElementById("invitarMensaje").value = `${texto}\n${this.enlace}-${a}`;
    },

    async copiar() {
      const campo = document.getElementById("invitarMensaje");
      try {
        await navigator.clipboard.writeText(campo.value);
        utils.mostrarAlerta("Mensaje copiado: pégalo donde quieras", "success");
      } catch (e) {
        campo.select(); // sin permiso para copiar: queda seleccionado
      }
    },

    whatsapp() {
      window.open(`https://wa.me/?text=${encodeURIComponent(document.getElementById("invitarMensaje").value)}`, "_blank", "noopener");
    },

    correo() {
      window.location.href = `mailto:?subject=${encodeURIComponent("Te invito a DentalJobs")}&body=${encodeURIComponent(document.getElementById("invitarMensaje").value)}`;
    },

    // Quien llega con el enlace: se guarda el código hasta que se registre (aunque
    // recargue) y se abre el registro que toca, diciendo quién le invita
    async recibir(argumento) {
      if (estadoApp.usuario) return utils.mostrarAlerta("Ya tienes una cuenta en DentalJobs. ¡Gracias!", "info");
      const [codigo, a] = argumento.split("-");
      try { sessionStorage.setItem("invitacion", codigo); } catch (e) { /* sin sessionStorage */ }
      const clinica = a === "clinica";
      if (clinica) app.modal.abrirAuthEmpresa(); else app.modal.abrirAuthCandidato();
      document.querySelector(`#${clinica ? "modalAuthEmpresa" : "modalAuthCandidato"} .tab-btn:nth-child(2)`).click();
      const invita = await utils.requestOpcional(`/invitaciones/${encodeURIComponent(codigo)}`);
      if (!invita?.nombre) return;
      document.querySelectorAll(".nota-invitacion").forEach(nota => {
        nota.textContent = `${invita.nombre} te invita a DentalJobs`;
        nota.hidden = false;
      });
    },

    olvidar() {
      try { sessionStorage.removeItem("invitacion"); } catch (e) { /* sin sessionStorage */ }
      document.querySelectorAll(".nota-invitacion").forEach(nota => { nota.hidden = true; });
    },

    codigo() {
      try { return sessionStorage.getItem("invitacion") || undefined; } catch (e) { return undefined; }
    }
  },

  // ============================================
  // Módulo: Reseñas
  // ============================================

  resenyas: {
    candidaturaActual: null,
    puntuacionSeleccionada: 0,

    estrellasHtml(media) {
      if (media === null || media === undefined) return '';
      const llenas = Math.round(media);
      return '★'.repeat(llenas) + '☆'.repeat(5 - llenas);
    },

    // Desde el aviso "¿Cómo ha ido?" (#valorar=<candidatura>)
    async abrirPorEnlace(candidaturaId) {
      const { nombre, valorada } = await utils.request(`/resenyas/candidatura/${encodeURIComponent(candidaturaId)}`);
      if (valorada) return utils.mostrarAlerta(`Ya has valorado a ${nombre}. ¡Gracias!`, "info");
      this.abrirFormulario(candidaturaId, nombre);
    },

    abrirFormulario(candidaturaId, nombreOtro) {
      this.candidaturaActual = candidaturaId;
      this.puntuacionSeleccionada = 0;
      utils.ponerTexto(document.getElementById("resenyaTitle"), `[[star]] Valorar a ${nombreOtro}`);
      document.getElementById("resenyaComentario").value = "";
      document.getElementById("resenyaEstrellasTexto").textContent = "Elige una puntuación";
      this.renderEstrellas();
      document.getElementById("modalResenya").classList.add("active");
    },

    renderEstrellas() {
      document.getElementById("resenyaEstrellas").innerHTML = [1, 2, 3, 4, 5].map(v =>
        `<button type="button" class="resenya-estrella" aria-label="${v} de 5: ${this.TEXTOS_PUNTUACION[v]}" aria-pressed="false" onclick="app.resenyas.seleccionar(${v})">☆</button>`
      ).join("");
    },

    TEXTOS_PUNTUACION: { 1: "Muy mala", 2: "Mala", 3: "Normal", 4: "Buena", 5: "Excelente" },

    // Se cambian los botones que ya hay: volver a pintarlos perdería el foco del teclado
    seleccionar(valor) {
      this.puntuacionSeleccionada = valor;
      document.getElementById("resenyaEstrellasTexto").textContent = `${valor}/5 — ${this.TEXTOS_PUNTUACION[valor]}`;
      document.querySelectorAll("#resenyaEstrellas button").forEach((boton, i) => {
        boton.textContent = i < valor ? "★" : "☆";
        boton.classList.toggle("activa", i < valor);
        boton.setAttribute("aria-pressed", String(i + 1 === valor));
      });
    },

    async enviar() {
      if (!this.candidaturaActual) return;
      if (!this.puntuacionSeleccionada) {
        utils.mostrarAlerta("Elige una puntuación de 1 a 5 estrellas", "error");
        return;
      }

      try {
        await utils.request("/resenyas", {
          method: "POST",
          body: JSON.stringify({
            candidatura_id: this.candidaturaActual,
            puntuacion: this.puntuacionSeleccionada,
            comentario: document.getElementById("resenyaComentario").value
          })
        });
        document.getElementById("modalResenya").classList.remove("active");
        utils.mostrarAlerta("¡Gracias por tu valoración!", "success");
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async cargarResumen(usuarioId) {
      try {
        return await utils.request(`/resenyas/usuario/${usuarioId}`);
      } catch (error) {
        console.error("Error al cargar reseñas:", error);
        return { media: null, total: 0, resenyas: [] };
      }
    },

    // Bloque HTML con la media de reseñas para incrustar en perfiles
    resumenHtml(resumen, usuarioId, nombre) {
      if (!resumen || resumen.total === 0) {
        return `<p style="margin: 0.3rem 0; font-size: max(var(--letra-s), 0.95rem); color: var(--gray-500);">Sin valoraciones todavía</p>`;
      }
      return `
        <p style="margin: 0.3rem 0; font-size: 1.05rem;">
          <span style="color: var(--warning); letter-spacing: 2px;">${this.estrellasHtml(resumen.media)}</span>
          <strong>${resumen.media}</strong> · ${resumen.total} valoraci${resumen.total === 1 ? 'ón' : 'ones'}
          <button data-tooltip="Ver todas las reseñas" class="btn-text btn-small" onclick="app.resenyas.verDeUsuario(${usuarioId}, '${utils.argJs(nombre || '')}')">Ver reseñas</button>
        </p>
      `;
    },

    async verDeUsuario(usuarioId, nombre) {
      const resumen = await this.cargarResumen(usuarioId);

      let html = `<div class="candidatos-list">`;
      if (resumen.total === 0) {
        html += `<p style="text-align: center; color: var(--gray-500);">Este usuario aún no tiene reseñas.</p>`;
      } else {
        html += `
          <div style="text-align: center; margin-bottom: 1.5rem;">
            <span style="color: var(--warning); font-size: 1.8rem; letter-spacing: 3px;">${this.estrellasHtml(resumen.media)}</span>
            <p style="margin: 0.3rem 0; color: var(--gray-500);">${resumen.media} de 5 · ${resumen.total} valoraci${resumen.total === 1 ? 'ón' : 'ones'}</p>
          </div>
        `;
        resumen.resenyas.forEach(r => {
          html += `
            <div style="background: white; border: 1px solid var(--gray-200); border-radius: 8px; padding: 1.25rem; margin-bottom: 1rem;">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem;">
                <strong style="color: var(--primary-dark);">${utils.escapeHtml(r.autor_nombre)} ${r.autor_tipo === 'clinica' ? ico('hospital') : ico('stethoscope')}</strong>
                <span style="color: var(--warning); letter-spacing: 1px;">${this.estrellasHtml(r.puntuacion)}</span>
              </div>
              ${r.comentario ? `<p style="margin: 0.5rem 0; color: var(--gray-700); white-space: pre-wrap;">${utils.escapeHtml(r.comentario)}</p>` : ''}
              <span style="font-size: max(var(--letra-xs), 0.8rem); color: var(--gray-500);">${utils.formatearFecha(r.creado_en)}</span>
            </div>
          `;
        });
      }
      html += `</div>`;

      document.getElementById("interesadosBody").innerHTML = html;
      document.getElementById("modalInteresados").querySelector(".modal-header h2").textContent = `Reseñas de ${nombre}`;
      document.getElementById("modalInteresados").classList.add("active");
    }
  },

  // ============================================
  // Módulo: Chat
  // ============================================

  chat: {
    pollingInterval: null,
    conversacionActual: null,
    // Sala compartida abierta ('todos' | 'clinicas' | 'dentistas'), o null si se está
    // en una conversación 1:1 o en la bandeja. Nunca coexiste con conversacionActual.
    salaActual: null,
    ultimaSenalEscribiendo: 0,
    // Mientras se elige con quién empezar un chat nuevo (fuera de la bandeja y de una
    // conversación), el polling no debe repintar la bandeja encima de esta vista.
    enDirectorio: false,
    // Límite de los adjuntos subidos desde el chat (tipo 'chat' en el backend).
    // El CV y el Book del perfil se referencian ya subidos, así que no lo aplican.
    MAX_ADJUNTO_MB: 25,
    // Adjuntos a la espera de que se pulse "Enviar". Cada uno es un fichero recién
    // elegido/arrastrado ({ file }) o un archivo del perfil ya subido ({ archivoId }).
    // Al enviar, cada adjunto va en su propio mensaje (el texto acompaña al primero).
    adjuntosPendientes: [],
    atajosArchivos: null,

    async abrir() {
      if (!estadoApp.usuario) {
        utils.mostrarAlerta("Debes iniciar sesión", "error");
        return;
      }
      this.conversacionActual = null;
      document.getElementById("modalChat").classList.add("active");
      await this.renderConversaciones();
      this.iniciarPolling();
    },

    cerrar() {
      this.detenerPolling();
      this.conversacionActual = null;
      this.salaActual = null;
      this.enDirectorio = false;
      document.getElementById("modalChat").classList.remove("active");
      app.chat.actualizarContador();
    },

    async actualizarContador() {
      if (!estadoApp.usuario) return;
      try {
        const data = await utils.request("/chat/no-leidos");
        app.navegacion.contador(document.querySelectorAll(".contador-chat"), data.total);
      } catch (error) {
        console.error("Error al contar mensajes no leídos:", error);
      }
    },

    // Foto o icono de la persona; de quien solo se sabe el nombre, el genérico
    avatarHtml(fotoId, tipo) {
      return fotoId || tipo ? utils.avatarTarjetaHtml(fotoId, tipo) : `<span class="tarjeta-avatar">${ico("user-circle")}</span>`;
    },

    // Una fila de la bandeja o del directorio: quién, una línea más y algo a la derecha
    filaHtml({ id, nombre, fotoId, tipo, texto, derecha, accion }) {
      return `<button type="button" class="chat-conversacion-item" onclick="app.chat.${accion}(${id}, '${utils.argJs(nombre || "Usuario")}')">
          ${this.avatarHtml(fotoId, tipo)}
          <span class="chat-conversacion-info">
            <strong>${utils.escapeHtml(nombre || "Usuario")}</strong>
            <span class="chat-conversacion-ultimo">${utils.escapeHtml(texto || "")}</span>
          </span>
          <span class="chat-conversacion-meta">${derecha}</span>
        </button>`;
    },

    async renderConversaciones() {
      this.enDirectorio = false;
      try {
        const data = await utils.request("/chat/conversaciones");
        const conversaciones = data.conversaciones || [];

        // Contactos de perfil: los pendientes se aceptan aquí; los ya aceptados se
        // añaden a la lista aunque no tengan mensajes, para poder escribir el primero.
        // Se indexa por persona (no por contacto): con alguien hay un solo hilo.
        let pendientes = [];
        try {
          const c = await utils.request("/contactos-perfil");
          pendientes = (c.recibidos || []).filter(x => x.estado === 'pendiente');

          const yaEnLista = new Set(conversaciones.map(cv => cv.otro_id));
          const añadirAceptado = (otroId, otroNombre, fecha, otroTipo) => {
            if (!otroId || yaEnLista.has(otroId)) return;
            yaEnLista.add(otroId);
            conversaciones.push({ otro_id: otroId, otro_nombre: otroNombre, otro_tipo: otroTipo, ultimo_mensaje: "", ultima_fecha: fecha, no_leidos: 0 });
          };
          (c.enviados || []).filter(x => x.estado === 'aceptada').forEach(x => añadirAceptado(x.perfil_id, x.perfil_nombre, x.actualizado_en));
          (c.recibidos || []).filter(x => x.estado === 'aceptada').forEach(x => añadirAceptado(x.solicitante_id, x.solicitante_nombre, x.actualizado_en, x.solicitante_tipo));
        } catch (e) { /* sin contactos */ }

        utils.ponerTexto(document.getElementById("chatTitle"), "[[chat-circle-dots]] Mensajes de chat");

        const nuevoChatHtml = `<button data-tooltip="Elegir con quién empezar una conversación nueva" class="btn-primary chat-nuevo" onclick="app.chat.abrirDirectorio()">${ico("plus")} Nuevo chat</button>`;

        let pendientesHtml = "";
        if (pendientes.length) {
          pendientesHtml = `<div>
            <h4 class="titulo-bloque">Solicitudes de contacto</h4>` +
            pendientes.map(p => `
              <div id="contacto-${p.id}" class="nota nota-suplencia">
                <strong>${utils.escapeHtml(p.solicitante_nombre || 'Usuario')}</strong>
                <span style="color:var(--gray-500);font-size:max(var(--letra-xs), .85rem);"> (${p.solicitante_tipo === 'dentista' ? 'Dentista' : 'Clínica'})</span>
                ${p.mensaje ? `<p style="margin:.3rem 0;font-size:max(var(--letra-s), .9rem);color:var(--gray-600);">${utils.escapeHtml(p.mensaje)}</p>` : ''}
                <div style="display:flex;gap:.5rem;margin-top:.4rem;">
                  <button data-tooltip="Aceptar la solicitud de contacto" class="btn-primary btn-small" onclick="app.chat.responderContacto(${p.id}, 'aceptada')">Aceptar</button>
                  <button data-tooltip="Rechazar la solicitud de contacto" class="btn-outline btn-small" onclick="app.chat.responderContacto(${p.id}, 'rechazada')">Rechazar</button>
                </div>
              </div>`).join("") + `</div>`;
        }

        if (conversaciones.length === 0 && !pendientes.length) {
          document.getElementById("chatBody").innerHTML = utils.vacioHtml("chat-circle-dots", "Todavía no tienes conversaciones",
            "Escribe a cualquier clínica o dentista de la plataforma.", nuevoChatHtml);
          return;
        }

        let html = nuevoChatHtml + pendientesHtml + `<div class="chat-conversaciones">`;
        conversaciones.forEach(c => {
          const ultimo = c.ultimo_mensaje || "";
          html += this.filaHtml({
            id: c.otro_id, nombre: c.otro_nombre, fotoId: c.otro_foto_id, tipo: c.otro_tipo, accion: "abrirConversacion",
            texto: ultimo.length > 60 ? `${ultimo.slice(0, 60)}…` : ultimo || "Escríbele el primer mensaje",
            derecha: `<span class="chat-conversacion-fecha">${utils.formatearFecha(c.ultima_fecha)}</span>${c.no_leidos > 0 ? `<span class="chat-no-leidos">${c.no_leidos}</span>` : ""}`
          });
        });
        html += `</div>`;
        document.getElementById("chatBody").innerHTML = html;
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async responderContacto(id, estado) {
      try {
        await utils.request(`/contactos-perfil/${id}`, { method: "PUT", body: JSON.stringify({ estado }) });
        utils.mostrarAlerta(estado === 'aceptada' ? "Contacto aceptado, ya podéis chatear" : "Contacto rechazado", "success");
        await this.renderConversaciones();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Pestaña para elegir con quién empezar un chat nuevo: las salas son un único
    // canal compartido según el tipo ("Todas las clínicas"/"Todos los dentistas" solo
    // se ofrecen a ese tipo de usuario; ni siquiera aparecen para el otro), y además
    // se puede elegir a una persona concreta para un hilo 1:1 privado.
    abrirDirectorio() {
      this.conversacionActual = null;
      this.enDirectorio = true;
      const tipo = estadoApp.usuario?.tipo;
      utils.ponerTexto(document.getElementById("chatTitle"), "[[chat-circle-dots]] Nuevo chat");
      document.getElementById("chatBody").innerHTML = `
        <button class="btn-text btn-small chat-volver" onclick="app.chat.renderConversaciones()">← Volver a conversaciones</button>
        <p class="ayuda">¿Con quién quieres empezar a chatear?</p>
        <div class="chat-elegir">
          <button class="btn-outline" onclick="app.chat.abrirSala('todos')">${ico('users')} Todas las clínicas y dentistas</button>
          ${tipo === 'clinica' ? `<button class="btn-outline" onclick="app.chat.abrirSala('clinicas')">${ico('hospital')} Todas las clínicas</button>` : ''}
          ${tipo === 'dentista' ? `<button class="btn-outline" onclick="app.chat.abrirSala('dentistas')">${ico('stethoscope')} Todos los dentistas</button>` : ''}
          <button class="btn-outline" onclick="app.chat.renderDirectorio('clinica')">${ico('hospital')} Selecciona una clínica</button>
          <button class="btn-outline" onclick="app.chat.renderDirectorio('dentista')">${ico('stethoscope')} Selecciona un dentista</button>
        </div>
      `;
    },

    // Lista de personas de un tipo para elegir una y abrirle un hilo 1:1 privado
    // (a diferencia de las salas, que son un canal compartido). Ordenada por
    // cercanía y, a igualdad, por el último apellido del nombre.
    async renderDirectorio(tipo) {
      const titulos = { clinica: "[[chat-circle-dots]] Elige una clínica", dentista: "[[chat-circle-dots]] Elige un dentista" };
      utils.ponerTexto(document.getElementById("chatTitle"), titulos[tipo] || "[[chat-circle-dots]] Nuevo chat");
      document.getElementById("chatBody").innerHTML = `
        <button class="btn-text btn-small chat-volver" onclick="app.chat.abrirDirectorio()">← Volver</button>
        <div id="chatDirectorioLista">${utils.siluetas({ lineas: 6 })}</div>
      `;
      try {
        const data = await utils.request(`/chat/directorio?tipo=${tipo}`);
        const perfiles = data.perfiles || [];
        const cont = document.getElementById("chatDirectorioLista");
        if (!cont) return;

        if (!perfiles.length) {
          const vacios = { clinica: 'No hay clínicas disponibles todavía', dentista: 'No hay dentistas disponibles todavía' };
          cont.innerHTML = utils.vacioHtml("users", vacios[tipo] || "No hay nadie disponible todavía");
          return;
        }

        cont.innerHTML = `<div class="chat-conversaciones">` + perfiles.map(p => this.filaHtml({
          id: p.id, nombre: p.nombre, fotoId: p.foto_perfil_archivo_id, tipo, texto: p.ciudad, accion: "iniciarNuevoChat",
          derecha: p.distanciaKm != null ? `<span class="chat-conversacion-fecha">${Math.round(p.distanciaKm)} km</span>` : ""
        })).join("") + `</div>`;
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    async iniciarNuevoChat(otroId, otroNombre) {
      await this.abrirConversacion(otroId, otroNombre);
    },

    // Abre una sala compartida: un único canal para todo el que tenga acceso, no un
    // hilo privado por persona. Reutiliza la misma UI de hilo que el chat 1:1.
    async abrirSala(sala) {
      this.enDirectorio = false;
      this.conversacionActual = null;
      this.salaActual = sala;
      this.adjuntosPendientes = [];
      const nombres = { todos: 'Todas las clínicas y dentistas', clinicas: 'Todas las clínicas', dentistas: 'Todos los dentistas' };
      this.renderHiloUI(nombres[sala] || 'Sala');
      await this.refrescarHilo(true);
      this.cargarAtajosArchivos();
      const input = document.getElementById("chatInput");
      if (input) input.focus();
    },

    renderHiloUI(otroNombre) {
      utils.ponerTexto(document.getElementById("chatTitle"), `[[chat-circle-dots]] ${otroNombre}`);
      document.getElementById("chatBody").innerHTML = `
        <div class="chat-hilo" id="chatHilo"
             ondragenter="app.chat.arrastrarEncima(event)"
             ondragover="app.chat.arrastrarEncima(event)"
             ondragleave="app.chat.arrastrarFuera(event)"
             ondrop="app.chat.soltarArchivos(event)">
          <div id="chatDropOverlay" class="chat-drop-overlay">${ico('paperclip')} Suelta los archivos para adjuntarlos</div>
          <button data-tooltip="Volver a la lista de conversaciones" class="btn-text btn-small chat-volver" onclick="app.chat.volverALista()">← Todas las conversaciones</button>
          <div id="chatEscribiendo" class="chat-escribiendo" style="visibility: hidden;">escribiendo…</div>
          <div id="chatMensajes" class="chat-mensajes">${utils.siluetas({ lineas: 4 })}</div>
          <div id="chatAtajos" class="chat-atajos"></div>
          <div id="chatAdjuntoPendiente" class="chat-adjunto-pendiente" style="display: none;"></div>
          <form class="chat-input-row" onsubmit="event.preventDefault(); app.chat.enviar();">
            <input id="chatFile" type="file" multiple accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,image/*" style="display: none;" onchange="app.chat.adjuntarFichero()">
            <button type="button" class="chat-adjuntar-btn" data-tooltip="Adjuntar archivos (máx ${this.MAX_ADJUNTO_MB} MB)" onclick="document.getElementById('chatFile').click()">${ico('paperclip')}</button>
            <input id="chatInput" type="text" placeholder="Escribe un mensaje…" autocomplete="off" oninput="app.chat.notificarEscribiendo()">
            <button data-tooltip="Enviar el mensaje" type="submit" class="btn-primary">Enviar</button>
          </form>
          <p class="chat-adjunto-limite">Arrastra aquí tus archivos o pulsa ${ico('paperclip')} · hasta ${this.MAX_ADJUNTO_MB} MB cada uno.</p>
        </div>
      `;
    },

    // Con una persona hay un solo hilo: basta su id para identificarlo.
    //
    // El nombre es opcional a propósito. Abrir el hilo NO puede depender de haberlo
    // averiguado antes: cuando se llega desde una notificación solo se tiene el id, y
    // si la petición que resolvía el nombre fallaba (servidor dormido, red mala) el
    // usuario acababa en la bandeja en vez de en su conversación. Ahora el hilo se
    // abre siempre y el nombre se rellena cuando llega, si llega.
    async abrirConversacion(otroId, otroNombre) {
      this.enDirectorio = false;
      this.salaActual = null;
      this.conversacionActual = { otro_id: otroId, otro_nombre: otroNombre };
      this.adjuntosPendientes = [];
      this.renderHiloUI(otroNombre || "Conversación");
      const hilo = this.refrescarHilo(true);
      this.cargarAtajosArchivos();

      if (!otroNombre) {
        utils.requestOpcional(`/usuarios/${otroId}/publico`).then(perfil => {
          const nombre = perfil?.usuario?.nombre || perfil?.nombre;
          // Solo si seguimos en el mismo hilo: el usuario pudo cambiar mientras tanto
          if (nombre && this.conversacionActual?.otro_id === otroId) {
            this.conversacionActual.otro_nombre = nombre;
            const titulo = document.getElementById("chatTitle");
            if (titulo) utils.ponerTexto(titulo, `[[chat-circle-dots]] ${nombre}`);
          }
        });
      }

      await hilo;
      const input = document.getElementById("chatInput");
      if (input) input.focus();
    },

    async volverALista() {
      this.conversacionActual = null;
      this.salaActual = null;
      await this.renderConversaciones();
    },

    async refrescarHilo(forzarScroll = false) {
      const conv = this.conversacionActual;
      const sala = this.salaActual;
      if (!conv && !sala) return;

      try {
        const data = await utils.request(sala ? `/chat/sala/${sala}` : `/chat/con/${conv.otro_id}`);
        const mensajes = data.mensajes || [];
        const contenedor = document.getElementById("chatMensajes");
        if (!contenedor) return;

        const estabaAbajo = forzarScroll ||
          (contenedor.scrollHeight - contenedor.scrollTop - contenedor.clientHeight < 60);

        if (mensajes.length === 0) {
          contenedor.innerHTML = utils.vacioHtml("chat-circle-dots", "Todavía no hay mensajes", "¡Escribe el primero!");
        } else {
          // En un hilo único conviene saber sobre qué se hablaba. Los mensajes que
          // salieron de una publicación llevan una etiqueta, y solo se pinta cuando
          // cambia respecto al anterior: repetirla en cada burbuja sería ruido.
          let contextoAnterior = null;
          contenedor.innerHTML = mensajes.map(m => {
            const esMio = m.usuario_id === estadoApp.usuario.id;
            const ticks = (esMio && !sala)
              ? `<span class="chat-ticks ${m.leido ? 'chat-ticks-leido' : ''}">${ico(m.leido ? 'checks' : 'check')}</span>`
              : '';
            const hora = utils.fechaDeServidor(m.creado_en).toLocaleTimeString("es-ES", { hour: '2-digit', minute: '2-digit' });

            const contexto = m.publicacion_id
              ? `${m.publicacion_tipo === 'oferta' ? 'Oferta' : m.publicacion_tipo === 'suplencia' ? 'Suplencia' : 'Solicitud'}${m.publicacion_ciudad ? ' de ' + m.publicacion_ciudad : ''}`
              : m.contacto_perfil_id ? 'Contacto de perfil' : null;
            let separador = '';
            if (contexto && contexto !== contextoAnterior) {
              separador = `<div class="chat-contexto">sobre: ${utils.escapeHtml(contexto)}</div>`;
            }
            contextoAnterior = contexto;

            // En una sala hablan varias personas: hace falta saber quién escribió
            // cada mensaje que no es mío (en un hilo 1:1 ya se sabe por el título).
            const remitenteHtml = (sala && !esMio)
              ? `<span class="chat-burbuja-remitente">${utils.escapeHtml(m.remitente_nombre_usuario || m.remitente_nombre || 'Usuario')}</span>`
              : '';

            const cuerpoHtml = m.cuerpo ? `<p>${utils.escapeHtml(m.cuerpo)}</p>` : '';
            const adjuntoHtml = m.archivo_id ? this.renderAdjunto(m) : '';

            return separador + `
              <div class="chat-burbuja ${esMio ? 'chat-burbuja-mia' : 'chat-burbuja-otro'}">
                ${remitenteHtml}${cuerpoHtml}${adjuntoHtml}
                <span class="chat-burbuja-meta">${utils.formatearFecha(m.creado_en)} ${hora} ${ticks}</span>
              </div>
            `;
          }).join('');
        }

        const escribiendoEl = document.getElementById("chatEscribiendo");
        if (escribiendoEl) {
          escribiendoEl.style.visibility = data.escribiendo ? "visible" : "hidden";
        }

        if (estabaAbajo) {
          contenedor.scrollTop = contenedor.scrollHeight;
        }
      } catch (error) {
        console.error("Error al refrescar chat:", error);
      }
    },

    // Envía al pulsar "Enviar": texto, adjuntos pendientes, o ambos. Cada adjunto va
    // en su propio mensaje (el texto acompaña al primero), así valen varios ficheros
    // —p. ej. las imágenes que componen el Book— en un solo envío. Los ficheros recién
    // elegidos/arrastrados se suben ahora; el CV/Book del perfil ya está subido y solo
    // se referencia por su id.
    async enviar() {
      const conv = this.conversacionActual;
      const sala = this.salaActual;
      const input = document.getElementById("chatInput");
      if ((!conv && !sala) || this._enviando) return;

      const cuerpo = input ? input.value.trim() : "";
      const pendientes = this.adjuntosPendientes;
      if (!cuerpo && pendientes.length === 0) return;

      this._enviando = true;
      try {
        // Resolver el id de cada adjunto (subiendo los ficheros nuevos), en orden
        const archivoIds = [];
        for (const p of pendientes) {
          if (p.file) {
            const formData = new FormData();
            formData.append("archivo", p.file);
            formData.append("tipo", "chat");
            const resp = await utils.requestForm("/archivos/upload", formData);
            archivoIds.push(resp.id);
          } else {
            archivoIds.push(p.archivoId);
          }
        }

        const enviarMensaje = (body) => utils.request(sala ? `/chat/sala/${sala}` : `/chat/con/${conv.otro_id}`, {
          method: "POST",
          body: JSON.stringify(body)
        });

        if (archivoIds.length === 0) {
          await enviarMensaje({ cuerpo });
        } else {
          // El texto acompaña al primer adjunto; el resto van solos
          await enviarMensaje({ cuerpo, archivo_id: archivoIds[0] });
          for (let i = 1; i < archivoIds.length; i++) {
            await enviarMensaje({ cuerpo: "", archivo_id: archivoIds[i] });
          }
        }

        if (input) input.value = "";
        this.adjuntosPendientes = [];
        this.renderAdjuntosPendientes();
        await this.refrescarHilo(true);
      } catch (error) {
        // No se limpia ni el texto ni los adjuntos: así se puede reintentar sin rehacerlo
        utils.mostrarAlerta(error.message, "error");
      } finally {
        this._enviando = false;
      }
    },

    // Pinta la tarjeta de un adjunto dentro de una burbuja. El icono y la etiqueta
    // dependen de qué sea: el CV y el Book del perfil se reconocen por su tipo; un
    // fichero suelto ('chat') se muestra según su formato.
    renderAdjunto(m) {
      const mime = m.archivo_mime || '';
      let icono, etiqueta;
      if (m.archivo_tipo === 'cv') {
        icono = ico('file-text'); etiqueta = 'CV';
      } else if (m.archivo_tipo === 'portfolio') {
        icono = ico('book-open'); etiqueta = 'Book';
      } else if (mime.startsWith('image/')) {
        icono = ico('image'); etiqueta = 'Imagen';
      } else if (mime === 'application/pdf') {
        icono = ico('file-text'); etiqueta = 'PDF';
      } else {
        icono = ico('paperclip'); etiqueta = 'Archivo';
      }
      const tamanyo = m.archivo_tamanyo ? ' · ' + utils.formatearTamanyo(m.archivo_tamanyo) : '';
      return `
        <a class="chat-adjunto" href="${utils.urlArchivo(m.archivo_id)}" target="_blank" rel="noopener">
          <span class="chat-adjunto-icono">${icono}</span>
          <span class="chat-adjunto-texto">
            <span class="chat-adjunto-nombre">${utils.escapeHtml(m.archivo_nombre || 'Archivo')}</span>
            <span class="chat-adjunto-meta">${etiqueta}${tamanyo}</span>
          </span>
        </a>`;
    },

    // Los dentistas tienen a mano botones para adjuntar su CV y su Book sin tener que
    // volver a subirlos. El CV se genera al vuelo desde su perfil (no hace falta que
    // exista un archivo ya subido); el Book puede estar compuesto por varios ficheros,
    // que sí se referencian tal cual los guardó en su perfil.
    async cargarAtajosArchivos() {
      const cont = document.getElementById("chatAtajos");
      if (!cont) return;
      cont.innerHTML = '';
      this.atajosArchivos = null;
      if (!estadoApp.usuario || estadoApp.usuario.tipo !== 'dentista') return;
      try {
        const archivos = await utils.request(`/archivos/usuario/${estadoApp.usuario.id}`);
        const book = archivos.filter(a => a.tipo === 'portfolio');
        this.atajosArchivos = { portfolio: book };
        let html = `<button data-tooltip="Adjuntar tu CV a este mensaje" type="button" class="chat-atajo" onclick="app.chat.adjuntarMiCv()">${ico('file-text')} Adjuntar mi CV</button>`;
        if (book.length) html += `<button data-tooltip="Adjuntar tu Book a este mensaje" type="button" class="chat-atajo" onclick="app.chat.adjuntarPerfil('portfolio')">${ico('book-open')} Adjuntar mi Book${book.length > 1 ? ` (${book.length})` : ''}</button>`;
        cont.innerHTML = html;
      } catch (error) {
        console.error("Error al cargar atajos de archivos:", error);
      }
    },

    // Añade un fichero a la lista de pendientes validando el tamaño (mismo tope que el
    // backend). Devuelve si se ha podido añadir. No envía nada: eso pasa en "Enviar".
    anadirFicheroPendiente(file) {
      if (file.size > this.MAX_ADJUNTO_MB * 1024 * 1024) {
        utils.mostrarAlerta(`«${file.name}» supera el máximo de ${this.MAX_ADJUNTO_MB} MB`, "error");
        return false;
      }
      this.adjuntosPendientes.push({ file, nombre: file.name, tamanyo: file.size, mime: file.type });
      return true;
    },

    // Elegir ficheros con el botón del clip (admite varios). Solo se dejan pendientes.
    adjuntarFichero() {
      const input = document.getElementById("chatFile");
      if (!input || input.files.length === 0) return;
      for (const file of input.files) this.anadirFicheroPendiente(file);
      input.value = '';
      this.renderAdjuntosPendientes();
      const caja = document.getElementById("chatInput");
      if (caja) caja.focus();
    },

    // Dejar pendiente el Book del perfil (no se re-sube: ya está subido, así que no le
    // aplica el tope del chat). Añade todos sus ficheros.
    adjuntarPerfil(tipo) {
      if (tipo !== 'portfolio') return;
      if (!this.atajosArchivos) return;
      const lista = this.atajosArchivos.portfolio || [];
      lista.forEach(a => {
        // No duplicar un archivo del perfil que ya esté pendiente
        if (this.adjuntosPendientes.some(p => p.archivoId === a.id)) return;
        this.adjuntosPendientes.push({ archivoId: a.id, nombre: a.nombre_archivo, tamanyo: a.tamanyo, tipo: a.tipo });
      });
      this.renderAdjuntosPendientes();
      const caja = document.getElementById("chatInput");
      if (caja) caja.focus();
    },

    // El CV no está ya subido en ningún sitio: se genera en el momento a partir de
    // "Mis datos" y "Trayectoria" y se guarda como adjunto de chat en el mismo paso.
    // No duplica si ya hay un CV pendiente de enviar (evita generarlo dos veces).
    async adjuntarMiCv() {
      if (this.adjuntosPendientes.some(p => p.tipo === 'cv')) return;
      try {
        const response = await utils.request("/archivos/mi-cv-chat", { method: "POST" });
        const a = response.archivo;
        this.adjuntosPendientes.push({ archivoId: a.id, nombre: a.nombre, tamanyo: a.tamanyo, tipo: a.tipo });
        this.renderAdjuntosPendientes();
        const caja = document.getElementById("chatInput");
        if (caja) caja.focus();
      } catch (error) {
        utils.mostrarAlerta(error.message, "error");
      }
    },

    // Arrastrar y soltar ficheros sobre el hilo para adjuntarlos.
    arrastrarEncima(event) {
      // Solo reaccionar si lo que se arrastra son ficheros, no texto/enlaces
      if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes('Files')) return;
      event.preventDefault();
      const hilo = document.getElementById("chatHilo");
      if (hilo) hilo.classList.add("chat-arrastrando");
    },

    arrastrarFuera(event) {
      const hilo = document.getElementById("chatHilo");
      if (!hilo) return;
      // Al pasar de un hijo a otro dentro del hilo, no se considera que se ha salido
      if (event.relatedTarget && hilo.contains(event.relatedTarget)) return;
      hilo.classList.remove("chat-arrastrando");
    },

    soltarArchivos(event) {
      event.preventDefault();
      const hilo = document.getElementById("chatHilo");
      if (hilo) hilo.classList.remove("chat-arrastrando");
      const files = event.dataTransfer && event.dataTransfer.files;
      if (!files || files.length === 0) return;
      for (const file of files) this.anadirFicheroPendiente(file);
      this.renderAdjuntosPendientes();
      const caja = document.getElementById("chatInput");
      if (caja) caja.focus();
    },

    // Vista previa de los adjuntos pendientes, cada uno con su botón para quitarlo.
    renderAdjuntosPendientes() {
      const cont = document.getElementById("chatAdjuntoPendiente");
      if (!cont) return;
      const lista = this.adjuntosPendientes;
      if (!lista.length) {
        cont.style.display = "none";
        cont.innerHTML = "";
        return;
      }
      cont.style.display = "flex";
      const caption = `<div class="chat-adjunto-pendiente-caption">Se enviará${lista.length > 1 ? 'n' : ''} al pulsar «Enviar»</div>`;
      cont.innerHTML = caption + lista.map((p, i) => {
        const mime = p.mime || '';
        let icono = ico('paperclip');
        if (p.tipo === 'cv') icono = ico('file-text');
        else if (p.tipo === 'portfolio') icono = ico('book-open');
        else if (mime.startsWith('image/')) icono = ico('image');
        else if (mime === 'application/pdf') icono = ico('file-text');
        const tamanyo = p.tamanyo ? utils.formatearTamanyo(p.tamanyo) : '';
        return `
          <div class="chat-adjunto-pendiente-item">
            <span class="chat-adjunto-pendiente-icono">${icono}</span>
            <span class="chat-adjunto-pendiente-texto">
              <span class="chat-adjunto-pendiente-nombre">${utils.escapeHtml(p.nombre || 'Archivo')}</span>
              <span class="chat-adjunto-pendiente-meta">${tamanyo}</span>
            </span>
            <button type="button" class="chat-adjunto-pendiente-quitar" data-tooltip="Quitar el adjunto" onclick="app.chat.quitarAdjuntoPendiente(${i})">${ico('x')}</button>
          </div>`;
      }).join('');
    },

    quitarAdjuntoPendiente(index) {
      this.adjuntosPendientes.splice(index, 1);
      this.renderAdjuntosPendientes();
    },

    notificarEscribiendo() {
      const conv = this.conversacionActual;
      if (!conv) return;
      // Throttle: como mucho una señal cada 2 segundos
      const ahora = Date.now();
      if (ahora - this.ultimaSenalEscribiendo < 2000) return;
      this.ultimaSenalEscribiendo = ahora;

      utils.request("/chat/escribiendo", {
        method: "POST",
        body: JSON.stringify({ destinatario_id: conv.otro_id })
      }).catch(err => console.error("Error señal escribiendo:", err));
    },

    iniciarPolling() {
      this.detenerPolling();
      this.pollingInterval = setInterval(async () => {
        const modal = document.getElementById("modalChat");
        if (!modal || !modal.classList.contains("active")) {
          this.detenerPolling();
          return;
        }
        if (this.conversacionActual || this.salaActual) {
          await this.refrescarHilo();
        } else if (!this.enDirectorio) {
          await this.renderConversaciones();
        }
      }, 3000);
    },

    detenerPolling() {
      if (this.pollingInterval) {
        clearInterval(this.pollingInterval);
        this.pollingInterval = null;
      }
    }
  },

  // ============================================
  // Módulo: Especialidades
  // ============================================

  especialidades: {
    async cargar() {
      try {
        const especialidades = await utils.request("/especialidades");
        estadoApp.especialidades = especialidades;
        app.especialidades.renderizarSelectos();
      } catch (error) {
        console.error(error);
      }
    },

    renderizarSelectos() {
      const selectores = [
        "filterEspecialidad",
        "ofertaEspecialidad",
        "solicitudEspecialidad"
      ];

      selectores.forEach(id => {
        const select = document.getElementById(id);
        if (!select) return;

        const opcionesHTML = estadoApp.especialidades
          .map(e => `<option value="${e.id}">${e.nombre}</option>`)
          .join("");

        const valorActual = select.value;
        select.innerHTML = `<option value="">Todas las especialidades</option>${opcionesHTML}`;
        select.value = valorActual;
      });
    }
  },

  // ============================================
  // Módulo: Test de compatibilidad (preferencias)
  //
  // Las mismas 5 preguntas para los dos lados: el dentista responde lo que busca
  // y la clínica lo que es. Cambia solo el enunciado, que viene del catálogo del
  // backend. Las ofertas heredan las respuestas de su clínica, así que esto se
  // rellena una vez y ya.
  // ============================================

  preferencias: {
    dimensiones: [],
    respuestas: {},
    // Prioridades personales (Fase 3): solo para dentistas
    dimsPrioridad: [],
    niveles: [],
    prioridades: {},

    async cargar() {
      try {
        const esDentista = estadoApp.tipoUsuario === 'dentista';
        const peticiones = [
          utils.request("/compatibilidad/catalogo"),
          utils.request("/preferencias")
        ];
        // El dentista, además del cuestionario, pondera las dimensiones (sus prioridades)
        if (esDentista) peticiones.push(utils.request("/prioridades"));
        const [catalogo, mias, prio] = await Promise.all(peticiones);
        this.dimensiones = catalogo.dimensiones || [];
        this.respuestas = mias.preferencias || {};
        if (prio) {
          this.dimsPrioridad = prio.dimensiones || [];
          this.niveles = prio.niveles || [];
          this.prioridades = prio.prioridades || {};
        }
        this.renderizar();
      } catch (error) {
        console.error("Error al cargar el test de compatibilidad:", error);
        const cont = document.getElementById("compatibilidadPreguntas");
        if (cont) cont.innerHTML = `<p style="color:var(--danger);">No se ha podido cargar el test. Inténtalo de nuevo.</p>`;
      }
    },

    renderizar() {
      const esDentista = estadoApp.tipoUsuario === 'dentista';
      const intro = document.getElementById("compatibilidadIntro");
      if (intro) {
        intro.textContent = esDentista
          ? "5 preguntas sobre cómo quieres trabajar. Con ellas calculamos tu % de encaje con cada clínica, y verás en qué coincidís y en qué no."
          : "5 preguntas sobre cómo es tu clínica. Los dentistas verán su % de encaje contigo, así que atraerás a quien de verdad encaja. Se responden una vez y valen para todas tus ofertas.";
      }

      const cont = document.getElementById("compatibilidadPreguntas");
      if (!cont) return;

      cont.innerHTML = this.dimensiones.map(dim => {
        const enunciado = esDentista ? dim.pregunta_dentista : dim.pregunta_clinica;
        const guardado = this.respuestas[dim.clave];

        const opciones = dim.opciones.map((op, i) => {
          const id = `pref_${dim.clave}_${i}`;
          const marcado = dim.tipo === 'multi'
            ? Array.isArray(guardado) && guardado.includes(op)
            : guardado === op;
          return `
            <label for="${id}">
              <input type="${dim.tipo === 'multi' ? 'checkbox' : 'radio'}"
                     id="${id}" name="pref_${dim.clave}" value="${utils.escapeHtml(op)}" ${marcado ? 'checked' : ''}>
              <span>${utils.escapeHtml(op)}</span>
            </label>`;
        }).join("");

        return `
          <div class="pregunta">
            <strong>${utils.escapeHtml(enunciado)}</strong>
            <p class="ayuda">${dim.tipo === 'multi' ? 'Puedes marcar varias' : 'Elige una'}</p>
            <div class="opciones">${opciones}</div>
          </div>`;
      }).join("");

      this.renderizarPrioridades();
    },

    // Bloque de prioridades: el dentista dice cuánto pesa cada dimensión en SU %.
    // Solo para dentistas (la clínica es el lado evaluado, no quien pondera).
    renderizarPrioridades() {
      const cont = document.getElementById("compatibilidadPrioridades");
      if (!cont) return;
      if (estadoApp.tipoUsuario !== 'dentista') { cont.innerHTML = ""; return; }

      const ETIQUETA_NIVEL = { alta: "Mucho", media: "Normal", baja: "Poco" };
      const filas = this.dimsPrioridad.map(dim => {
        const actual = this.prioridades[dim.clave] || "media";
        const opciones = this.niveles.map(n => {
          const id = `prio_${dim.clave}_${n}`;
          return `
            <label for="${id}">
              <input type="radio" id="${id}" name="prio_${dim.clave}" value="${n}" ${n === actual ? 'checked' : ''}>
              <span>${ETIQUETA_NIVEL[n] || n}</span>
            </label>`;
        }).join("");
        return `
          <div class="prioridad">
            <span>${utils.escapeHtml(dim.etiqueta)}</span>
            <div class="opciones">${opciones}</div>
          </div>`;
      }).join("");

      cont.innerHTML = `
        <div class="pregunta">
          <strong>${ico('sliders-horizontal')} ¿Qué es lo que más te importa?</strong>
          <p class="ayuda">Ajusta cuánto pesa cada aspecto en tu % de compatibilidad. Lo que marques como «Mucho» cuenta el doble; «Poco», la mitad.</p>
          ${filas}
        </div>`;
    },

    async guardar() {
      const preferencias = {};
      this.dimensiones.forEach(dim => {
        const marcados = Array.from(
          document.querySelectorAll(`input[name="pref_${dim.clave}"]:checked`)
        ).map(el => el.value);
        if (marcados.length === 0) return;
        preferencias[dim.clave] = dim.tipo === 'multi' ? marcados : marcados[0];
      });

      try {
        await utils.request("/preferencias", { method: 'PUT', body: JSON.stringify({ preferencias }) });
        this.respuestas = preferencias;

        // El dentista guarda además sus prioridades (cuánto pesa cada dimensión).
        if (estadoApp.tipoUsuario === 'dentista') {
          const prioridades = {};
          this.dimsPrioridad.forEach(dim => {
            const val = document.querySelector(`input[name="prio_${dim.clave}"]:checked`)?.value;
            if (val) prioridades[dim.clave] = val;
          });
          await utils.request("/prioridades", { method: 'PUT', body: JSON.stringify({ prioridades }) });
          this.prioridades = prioridades;
        }

        utils.mostrarAlerta("Respuestas guardadas", "success");
        // Al guardar bien, cerrar la ventana de perfil (cerrarPerfil refresca el
        // onboarding). El toast de éxito vive en el body, así que sigue visible.
        app.modal.cerrarPerfil();
      } catch (error) {
        console.error("Error al guardar las preferencias:", error);
        utils.mostrarAlerta("Error al guardar las respuestas", "error");
      }
    }
  },

  // ============================================
  // Módulo: Catálogos fijos (equipamiento, certificaciones)
  // ============================================

  catalogos: {
    equipamiento: [],      // catálogo completo (lo que existe)
    certificaciones: [],
    equipamientoClinica: null, // lo que tiene ESTA clínica; null = aún no consultado

    // El equipamiento propio de la clínica, cacheado. Se usa en la vista previa al
    // publicar, que antes lo sacaba de la sede: ahora es de la clínica entera.
    async cargarEquipamientoClinica() {
      if (this.equipamientoClinica !== null) return this.equipamientoClinica;
      const data = await utils.requestOpcional("/auth/mi-equipamiento");
      this.equipamientoClinica = data?.equipamiento || [];
      return this.equipamientoClinica;
    },

    async cargar() {
      if (this.equipamiento.length > 0 || this.certificaciones.length > 0) return;
      try {
        const data = await utils.request("/catalogos");
        this.equipamiento = data.equipamiento || [];
        this.certificaciones = data.certificaciones || [];
      } catch (error) {
        console.error("Error al cargar catálogos:", error);
      }
    },

    // Rellena el <select> de filtro de equipamiento/certificación
    renderizarFiltros() {
      const selEquipo = document.getElementById("filterEquipamiento");
      if (selEquipo) {
        const actual = selEquipo.value;
        selEquipo.innerHTML = `<option value="">Cualquier equipamiento</option>` +
          this.equipamiento.map(e => `<option value="${utils.escapeHtml(e)}">${utils.escapeHtml(e)}</option>`).join("");
        selEquipo.value = actual;
      }
      const selCert = document.getElementById("filterCertificacion");
      if (selCert) {
        const actual = selCert.value;
        selCert.innerHTML = `<option value="">Cualquier certificación</option>` +
          this.certificaciones.map(c => `<option value="${utils.escapeHtml(c)}">${utils.escapeHtml(c)}</option>`).join("");
        selCert.value = actual;
      }
    },

    // Checkboxes de equipamiento en el formulario de publicar (prefijo: 'oferta' o 'suplencia')
    renderizarEquipamientoPublicar(prefijo) {
      const contenedor = document.getElementById(`${prefijo}EquipamientoContainer`);
      if (!contenedor) return;
      contenedor.innerHTML = this.equipamiento.map(e => `
        <label>
          <input type="checkbox" value="${utils.escapeHtml(e)}">
          ${utils.escapeHtml(e)}
        </label>
      `).join("");
    },

    // Checkboxes de certificaciones en "Mis datos" del dentista
    renderizarCertificacionesPerfil(seleccionadas) {
      const contenedor = document.getElementById("certificacionesContainer");
      if (!contenedor) return;
      contenedor.innerHTML = this.certificaciones.map(c => `
        <label>
          <input type="checkbox" value="${utils.escapeHtml(c)}" ${seleccionadas.includes(c) ? 'checked' : ''}>
          ${utils.escapeHtml(c)}
        </label>
      `).join("");
    },

    // Checkboxes de equipamiento en "Mis datos" de la clínica. Antes se declaraba en
    // cada sede; ahora es de la clínica entera y todas sus ofertas lo heredan.
    renderizarEquipamientoPerfil(seleccionados) {
      const contenedor = document.getElementById("clinicaEquipamientoContainer");
      if (!contenedor) return;
      contenedor.innerHTML = this.equipamiento.map(e => `
        <label>
          <input type="checkbox" value="${utils.escapeHtml(e)}" ${seleccionados.includes(e) ? 'checked' : ''}>
          ${utils.escapeHtml(e)}
        </label>
      `).join("");
    }
  },

  candidaturas: {
    async enviarPostulacion() {
      if (!estadoApp.publicacionActual) return;

      const mensaje = document.getElementById("postulacionMensaje").value;
      const errorDiv = document.getElementById("postulacionError");

      // Recoger respuestas a las preguntas de criba (si las hay), en orden
      const camposPreguntas = Array.from(document.querySelectorAll("#postulacionPreguntas [data-pregunta-criba]"))
        .sort((a, b) => Number(a.dataset.preguntaCriba) - Number(b.dataset.preguntaCriba));
      const respuestas = camposPreguntas.map(c => c.value.trim());
      if (camposPreguntas.length > 0 && respuestas.some(r => r.length === 0)) {
        errorDiv.innerHTML = "Responde a todas las preguntas de la oferta.";
        errorDiv.style.display = "block";
        return;
      }

      try {
        await utils.request("/candidaturas", {
          method: "POST",
          body: JSON.stringify({
            publicacion_id: estadoApp.publicacionActual.id,
            mensaje: mensaje || null,
            respuestas: respuestas.length ? respuestas : undefined
          })
        });

        errorDiv.style.display = "none";
        utils.mostrarAlerta("¡Postulación enviada!", "success");
        app.modal.cerrarPostularseModal();
        app.modal.cerrarDetalle();
        await app.publicaciones.cargar();
        await app.ui.actualizarStats();
        app.onboarding.refrescar();
      } catch (error) {
        console.error("Error en postulación:", error);
        const mensajeError = error.message || "Error al enviar postulación";

        // Mostrar error dentro del modal
        errorDiv.textContent = mensajeError;
        errorDiv.style.display = "block";
      }
    },

    async retirarPostulacion(candidaturaId) {
      if (!await utils.confirmar("¿Retirar tu postulación?", "Retirar")) return;
      try {
        await utils.request(`/candidaturas/${candidaturaId}`, { method: "DELETE" });
        utils.mostrarAlerta("Postulación retirada", "success");

        // Cerrar modales que pudieran mostrar la postulación ya retirada
        ["modalDetalle", "modalInteresados"].forEach(id => {
          document.getElementById(id)?.classList.remove("active");
        });

        // Refrescar solo la vista donde estaba este botón, sin recargar toda
        // la página (eso perdía filtros y scroll, y cortaba el aviso de éxito)
        if (document.querySelector("#publicacionesContainer .kanban-board")) {
          await app.kanban.render();
        } else if (document.getElementById("publicacionesContainer")) {
          await app.publicaciones.cargar();
        }
        await app.ui.actualizarStats();
      } catch (error) {
        utils.mostrarAlerta("" + error.message, "error");
      }
    },

    async cargarCandidatos(publicacionId) {
      try {
        const data = await utils.request(`/publicaciones/${publicacionId}/candidatos`);
        const candidatos = data.candidatos || [];
        const container = document.getElementById("candidatosBody");
        if (!container) return;
        if (candidatos.length === 0) {
          container.innerHTML = utils.vacioHtml("users", "Aún no se ha postulado nadie", "Te avisaremos en cuanto alguien lo haga.");
          return;
        }
        const html = candidatos.map(c => {
          const estadoColor = utils.colorEstado(c.estado);
          // El postulante es un dentista (candidatándose a una oferta/suplencia de la
          // clínica) o una clínica (postulándose a la solicitud del dentista): el Book
          // es un porfolio de dentista, así que solo tiene sentido en el primer caso.
          const esDentista = c.tipo !== 'clinica';
          const nombreEsc = utils.escapeHtml((c.nombre || (esDentista ? 'este dentista' : 'esta clínica')).replace(/'/g, "\\'"));
          const perfilBtn = esDentista
            ? `<button class="btn-outline btn-small" onclick="app.perfiles.verDetalle(${c.usuario_id}, true)" data-tooltip="Perfil del dentista, con su CV">${ico('user-circle')} Perfil y CV</button>
               <button class="btn-outline btn-small" onclick="app.perfiles.verBook(${c.usuario_id}, '${nombreEsc}', true)" data-tooltip="Archivos del Book del dentista">${ico('book-open')} Book</button>`
            : `<button class="btn-outline btn-small" onclick="app.perfiles.verDetalle(${c.usuario_id}, true)" data-tooltip="Perfil de la clínica">${ico('user-circle')} Perfil</button>`;
          const contacto = [
            c.email && `${ico('envelope-simple')} ${utils.escapeHtml(c.email)}`,
            ...[c.telefono, c.movil].filter(Boolean).map(t => `${ico('phone')} ${utils.escapeHtml(t)}`)
          ].filter(Boolean);
          return `<article class="card tarjeta candidato">
            <div class="tarjeta-cabecera">
              ${utils.avatarTarjetaHtml(null, c.tipo)}
              <div>
                <h3>${utils.escapeHtml(c.nombre)}</h3>
                <p class="tarjeta-lugar">${esDentista ? "Dentista" : "Clínica"}${c.ciudad ? ` · ${utils.escapeHtml(c.ciudad)}` : ""}</p>
              </div>
              <span class="candidato-estado" style="background: ${estadoColor};">${utils.textoEstado(c.estado)}</span>
            </div>
            <ul class="ficha-contacto">${contacto.map(x => `<li>${x}</li>`).join("")}</ul>
            ${c.mensaje ? `<p class="nota">${utils.escapeHtml(c.mensaje)}</p>` : ""}
            ${utils.respuestasCribaHtml(c.respuestas)}
            <label class="candidato-cambio">Estado ${utils.selectorEstado(c.id, c.estado, `app.candidaturas.actualizarEstado(${c.id}, this.value, ${publicacionId})`)}</label>
            <div class="tarjeta-acciones">${perfilBtn}${app.perfiles.botonesContacto(c.usuario_id, c.nombre, c.tipo)}</div>
          </article>`;
        });
        container.innerHTML = html.join("");
      } catch (error) {
        console.error(error);
      }
    },

    async actualizarEstado(candidaturaId, nuevoEstado, publicacionId) {
      try {
        await utils.request(`/candidaturas/${candidaturaId}`, {
          method: "PUT",
          body: JSON.stringify({ estado: nuevoEstado })
        });
        utils.mostrarAlerta(`Candidatura ${nuevoEstado}`, "success");
        app.candidaturas.cargarCandidatos(publicacionId);
      } catch (error) {
        utils.mostrarAlerta("" + error.message, "error");
      }
    }
  }
};

// Cerradores globales de modales (presionando Esc)
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!document.getElementById("menuCuenta").hidden) return app.navegacion.cerrarMenu(true);
    // El visor de archivos va por encima de las ventanas y se cierra él mismo
    if (!document.querySelector(".visor-archivo")) app.modal.cerrarLaDeDelante();
  }
});

// Cerrador por clic fuera del modal - SOLO para modales activos
document.addEventListener("click", (e) => {
  // Solo cerrar si es click en un modal activo
  if (e.target.classList && e.target.classList.contains("modal") && e.target.classList.contains("active")) {
    app.modal.cerrarLaDeDelante();
  }

  // El menú de la cuenta se cierra al elegir algo o al hacer clic fuera
  if (!e.target.closest("[data-abre-menu], .menu-cuenta-nombre")) app.navegacion.cerrarMenu();

  // Cerrar el panel de notificaciones al hacer clic fuera de él y del botón campana
  const panel = document.getElementById("notifPanel");
  if (panel && panel.style.display === "block") {
    const dentro = panel.contains(e.target) || document.getElementById("btnNotif")?.contains(e.target);
    if (!dentro) panel.style.display = "none";
  }
});


// Función de debug para encontrar qué está bloqueando clicks
window.findBlocker = () => {
  console.log("=== BUSCANDO ELEMENTO QUE BLOQUEA ===");
  const buttons = Array.from(document.querySelectorAll('.stat-item, [onclick*="mostrar"]'));
  buttons.forEach(btn => {
    const rect = btn.getBoundingClientRect();
    const centerX = rect.x + rect.width / 2;
    const centerY = rect.y + rect.height / 2;
    const element = document.elementFromPoint(centerX, centerY);
    console.log("Button:", btn.textContent.trim());
    console.log("Element at position:", element?.id || element?.className || element?.tagName);
    console.log("z-index:", getComputedStyle(element)?.zIndex || "auto");
    console.log("pointer-events:", getComputedStyle(element)?.pointerEvents || "auto");
    console.log("display:", getComputedStyle(element)?.display || "auto");
    console.log("visibility:", getComputedStyle(element)?.visibility || "auto");
    console.log("---");
  });
};

// Inicializar la aplicación
app.ui.init();

// Los enlaces de email/notificación (#chat=, #candidatura=...) solo se procesan al
// cargar el script, arriba en init(). Si el navegador reutiliza una pestaña de
// DentalJobs ya abierta en vez de abrir una nueva —algo habitual en móvil al pulsar
// un enlace desde el correo—, el script no se vuelve a ejecutar y el cambio de hash
// pasaría desapercibido sin este listener: el usuario aterrizaba en lo que ya
// hubiera en pantalla (la bandeja del chat, por ejemplo) en vez de en el destino
// del enlace.
window.addEventListener("hashchange", () => app.auth.procesarEnlacesDeCorreo());

// Tooltips de botones (ver [data-tooltip] en style.css). Con delegación de eventos
// en document para que funcione también con botones pintados después vía innerHTML,
// sin tener que enganchar un listener a cada uno.
(function () {
  let tipEl = null;
  let objetivoActual = null;
  let temporizador = null;

  function elTip() {
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "app-tooltip";
      document.body.appendChild(tipEl);
    }
    return tipEl;
  }

  function posicionar(objetivo) {
    const tip = elTip();
    const r = objetivo.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    let left = r.left + r.width / 2 - tipRect.width / 2;
    let top = r.top - tipRect.height - 8;
    if (top < 4) top = r.bottom + 8;
    left = Math.max(4, Math.min(left, window.innerWidth - tipRect.width - 4));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function mostrar(objetivo) {
    const texto = objetivo.getAttribute("data-tooltip");
    if (!texto) return;
    const tip = elTip();
    tip.textContent = texto;
    objetivoActual = objetivo;
    tip.classList.add("visible");
    posicionar(objetivo);
  }

  function ocultar() {
    if (tipEl) tipEl.classList.remove("visible");
    objetivoActual = null;
  }

  document.addEventListener("mouseover", (e) => {
    const objetivo = e.target.closest("[data-tooltip]");
    if (!objetivo || objetivo === objetivoActual) return;
    clearTimeout(temporizador);
    temporizador = setTimeout(() => mostrar(objetivo), 300);
  });

  document.addEventListener("mouseout", (e) => {
    const objetivo = e.target.closest("[data-tooltip]");
    if (!objetivo) return;
    clearTimeout(temporizador);
    ocultar();
  });

  document.addEventListener("focusin", (e) => {
    const objetivo = e.target.closest("[data-tooltip]");
    if (objetivo) mostrar(objetivo);
  });

  document.addEventListener("focusout", (e) => {
    const objetivo = e.target.closest("[data-tooltip]");
    if (objetivo) ocultar();
  });

  document.addEventListener("mousedown", ocultar);
  document.addEventListener("scroll", ocultar, true);
  window.addEventListener("resize", ocultar);
})();

// El botón "Más filtros" cuenta los que están filtrando sin verse: se rehace al cambiar
// cualquiera y al pasar de ordenador a móvil (en el móvil se pliegan más)
document.getElementById("filterRow")?.addEventListener("change", () => app.filtros.sincronizarMas());
window.matchMedia("(max-width: 767px)").addEventListener("change", () => app.filtros.sincronizarMas());
