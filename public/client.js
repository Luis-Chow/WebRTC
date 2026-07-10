const socket = io(); // conexion con el Signaling Server

const configuracionICE = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

let miNombre = '';
let miRol = 'estud';
let miStream = null;      // mi camara + microfono
const conexiones = {};    // id del peer -> RTCPeerConnection (una por cada par)
const nombres = {};       // id -> nombre (para etiquetar los videos)
let ensordecido = false;       // no oigo al aula (yo mismo, o impuesto por el profesor)
let audioPendiente = false;    // hay videos cuyo audio quedo bloqueado por el autoplay

// El navegador permite el audio despues de la primera interaccion del usuario.
// En el primer clic (el que sea) re-aplicamos el silencio correcto a todos los
// videos. Este listener corre DESPUES del boton que se haya pulsado, asi que
// siempre ve el estado ya actualizado de ensordecido/bocinas.
document.addEventListener('click', () => {
  if (!audioPendiente) return;
  audioPendiente = false;
  aplicarSilencios();
});

// ============================================================
// 1. ENTRAR A LA SALA
// ============================================================
document.getElementById('btnEntrar').addEventListener('click', async () => {
  miNombre = document.getElementById('nombre').value.trim();
  miRol = document.getElementById('rol').value;
  if (!miNombre) return alert('Escribe tu nombre');

  // En HTTP "inseguro" (todo lo que no sea localhost o HTTPS) el navegador
  // ni siquiera expone navigator.mediaDevices: hay que avisarlo claramente.
  if (!navigator.mediaDevices) {
    return alert(
      'Este navegador bloquea la cámara porque la página no es segura (HTTP).\n' +
      'Opciones: entra por localhost, usa HTTPS (túnel), o habilita el flag\n' +
      '"Insecure origins treated as secure" en chrome://flags con esta dirección.'
    );
  }

  // Pido camara y microfono ANTES de entrar, para que las pistas
  // (tracks) ya existan cuando creemos las conexiones entre pares.
  try {
    miStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
  } catch (err) {
    return alert('No se pudo acceder a la cámara/micrófono: ' + err.message);
  }

  agregarVideo('yo', miStream, miNombre + ' (yo)', true);

  document.getElementById('entrada').classList.add('oculto');
  document.getElementById('app').classList.remove('oculto');

  // Las herramientas de dibujo solo las ve el Profesor (pizarra #2)
  if (miRol !== 'prof') document.getElementById('herramientas').classList.add('oculto');

  socket.emit('entrar', { nombre: miNombre, rol: miRol });
});

// ============================================================
// 2. SEÑALIZACION — el "apreton de manos" de la pizarra #1
// ============================================================

// El servidor me dice quienes ya estaban en la sala:
// yo les envio una OFERTA a cada uno = ① "solicita conexion"
socket.on('usuarios-existentes', (usuarios) => {
  usuarios.forEach(async (u) => {
    const pc = crearConexion(u.id);
    const oferta = await pc.createOffer();
    await pc.setLocalDescription(oferta);
    socket.emit('oferta', { para: u.id, descripcion: oferta });
  });
});

// Alguien nuevo me envio una oferta:
// le devuelvo una RESPUESTA = ② "acepta conexion"
socket.on('oferta', async ({ de, descripcion }) => {
  const pc = crearConexion(de);
  await pc.setRemoteDescription(descripcion);
  const respuesta = await pc.createAnswer();
  await pc.setLocalDescription(respuesta);
  socket.emit('respuesta', { para: de, descripcion: respuesta });
});

// El otro peer acepto mi oferta: guardo su descripcion y queda "establecido el vinculo"
socket.on('respuesta', async ({ de, descripcion }) => {
  await conexiones[de].setRemoteDescription(descripcion);
});

// Candidatos ICE: cada ruta posible (IP/puerto) que un peer descubre
// se la comparte al otro a traves del servidor de señalizacion.
socket.on('candidato-ice', async ({ de, candidato }) => {
  const pc = conexiones[de];
  if (!pc) return;
  try {
    await pc.addIceCandidate(candidato);
  } catch (err) {
    console.error('Error agregando candidato ICE:', err);
  }
});

socket.on('usuario-salio', (id) => {
  if (conexiones[id]) {
    conexiones[id].close();
    delete conexiones[id];
  }
  const caja = document.getElementById('caja-' + id);
  if (caja) caja.remove();
});

// Crea la conexion entre pares con un usuario especifico
function crearConexion(idPeer) {
  const pc = new RTCPeerConnection(configuracionICE);
  conexiones[idPeer] = pc;

  // Su cajita de video aparece desde ya (oscura) para ver el progreso
  agregarVideo(idPeer, null, (nombres[idPeer] || 'Participante') + ' (conectando...)', false);

  // Diagnostico: el estado de la conexion entre pares, visible en la etiqueta
  pc.onconnectionstatechange = () => {
    console.log('Conexión con', nombres[idPeer] || idPeer, '->', pc.connectionState);
    const etiqueta = document.getElementById('etiqueta-' + idPeer);
    if (!etiqueta) return;
    if (pc.connectionState === 'connected') {
      etiqueta.textContent = nombres[idPeer] || 'Participante';
    } else if (pc.connectionState === 'failed') {
      etiqueta.textContent = (nombres[idPeer] || '') + ' (sin conexión)';
    }
  };

  // Agrego MIS pistas de video y audio: esto es lo que el otro peer recibira
  miStream.getTracks().forEach((pista) => pc.addTrack(pista, miStream));

  // Cada vez que ICE descubre una ruta, se la envio al otro peer
  pc.onicecandidate = (evento) => {
    if (evento.candidate) {
      socket.emit('candidato-ice', { para: idPeer, candidato: evento.candidate });
    }
  };

  // Cuando llegan las pistas del otro peer, las muestro en su video.
  // OJO: ontrack se dispara al negociar, ANTES de que ICE termine;
  // la etiqueta conserva "(conectando...)" hasta estar conectados de verdad.
  pc.ontrack = (evento) => {
    const sufijo = pc.connectionState === 'connected' ? '' : ' (conectando...)';
    agregarVideo(idPeer, evento.streams[0], (nombres[idPeer] || 'Participante') + sufijo, false);
  };

  return pc;
}

// Crea (o actualiza) la cajita de video de un participante
function agregarVideo(id, stream, etiqueta, esLocal) {
  let caja = document.getElementById('caja-' + id);
  if (!caja) {
    caja = document.createElement('div');
    caja.className = 'video-caja';
    caja.id = 'caja-' + id;

    const video = document.createElement('video');
    video.id = 'video-' + id;
    video.autoplay = true;
    video.playsInline = true;
    // mi propio video va silenciado para no oirme (eco);
    // los remotos dependen del estado de ensordecido
    video.muted = esLocal || ensordecido;

    const nombre = document.createElement('span');
    nombre.className = 'etiqueta';
    nombre.id = 'etiqueta-' + id;

    caja.appendChild(video);
    caja.appendChild(nombre);
    document.getElementById('videos').appendChild(caja);
  }
  if (stream) {
    const video = document.getElementById('video-' + id);
    // ontrack llega DOS veces (pista de audio y de video); reasignar el mismo
    // stream reinicia el elemento y aborta el play() anterior — lo evitamos
    if (video.srcObject !== stream) video.srcObject = stream;
    if (!esLocal) {
      video.muted = ensordecido;
      video.play().catch(() => {
        // Chrome/Edge bloquean reproducir CON AUDIO sin interaccion del
        // usuario, pero SIN audio siempre se permite: el video se ve de
        // inmediato y el primer clic reactivara el sonido (aplicarSilencios).
        console.warn('Autoplay con audio bloqueado para', id, '- sonido tras el primer clic');
        video.muted = true;
        video.play().catch(() => {});
        audioPendiente = true;
      });
    }
  }
  document.getElementById('etiqueta-' + id).textContent = etiqueta;
}

// ============================================================
// 3. PANEL DE PARTICIPANTES — iconos de mic y bocina (pizarra #2)
// ============================================================
socket.on('lista-usuarios', (lista) => {
  lista.forEach((u) => { nombres[u.id] = u.nombre; });

  const contenedor = document.getElementById('participantes');
  contenedor.innerHTML = '';

  lista.forEach((u) => {
    const esYo = u.id === socket.id;
    const fila = document.createElement('div');
    fila.className = 'participante';

    const icono = document.createElement('span');
    icono.textContent = u.rol === 'prof' ? '👨‍🏫' : '🧑‍🎓';

    const nombre = document.createElement('span');
    nombre.className = 'nombre';
    nombre.textContent = u.nombre + (esYo ? ' (yo)' : '');

    fila.appendChild(icono);
    fila.appendChild(nombre);

    // Bocina: si soy profesor, es el boton de quitar/devolver la ESCUCHA a ese
    // participante (al quitarla, ese estudiante deja de oir a toda el aula).
    // Los estudiantes solo ven el estado de escucha de los demas.
    if (!esYo && miRol === 'prof') {
      const btnBocina = document.createElement('button');
      btnBocina.textContent = u.audioEncendido ? '🔊' : '🔇';
      btnBocina.title = u.audioEncendido
        ? 'Quitarle la escucha: dejará de oír al aula'
        : 'Devolverle la escucha';
      btnBocina.addEventListener('click', () => {
        socket.emit('cambiar-audio-usuario', { id: u.id, encendido: !u.audioEncendido });
      });
      fila.appendChild(btnBocina);
    } else if (!esYo) {
      const estadoAudio = document.createElement('span');
      estadoAudio.textContent = u.audioEncendido ? '🔊' : '🔇';
      fila.appendChild(estadoAudio);
    }

    // Microfono: en mi fila es un boton para apagar/encender MI mic;
    // si soy profesor, en las filas de los demas es el boton que silencia
    // PARA TODA EL AULA (apaga el mic en origen) y lo reactiva;
    // en cualquier otro caso solo muestra el estado que reporto ese usuario.
    if (esYo) {
      // Ensordecer: dejar de oir a todos (solo me afecta a mi)
      const btnEnsordecer = document.createElement('button');
      btnEnsordecer.textContent = ensordecido ? '🔇' : '🔊';
      btnEnsordecer.title = 'Ensordecer: dejar de oír a todos';
      btnEnsordecer.addEventListener('click', () => {
        ensordecido = !ensordecido;
        aplicarSilencios();
        btnEnsordecer.textContent = ensordecido ? '🔇' : '🔊';
        socket.emit('estado-audio', !ensordecido); // para el icono en el panel de todos
      });
      fila.appendChild(btnEnsordecer);

      const btnMic = document.createElement('button');
      btnMic.textContent = u.micEncendido ? '🎤' : '⛔';
      btnMic.title = 'Encender/apagar mi micrófono';
      btnMic.addEventListener('click', () => {
        const pista = miStream.getAudioTracks()[0];
        pista.enabled = !pista.enabled; // apaga la pista: el otro peer deja de oirme
        socket.emit('estado-mic', pista.enabled);
      });
      fila.appendChild(btnMic);
    } else if (miRol === 'prof') {
      // Como profesor puedo apagar Y reencender el microfono del participante
      const btnMic = document.createElement('button');
      btnMic.textContent = u.micEncendido ? '🎤' : '⛔';
      btnMic.title = u.micEncendido ? 'Silenciar su micrófono' : 'Reactivar su micrófono';
      btnMic.addEventListener('click', () => {
        socket.emit('cambiar-mic-usuario', { id: u.id, encendido: !u.micEncendido });
      });
      fila.appendChild(btnMic);
    } else {
      const estadoMic = document.createElement('span');
      estadoMic.textContent = u.micEncendido ? '🎤' : '⛔';
      fila.appendChild(estadoMic);
    }

    contenedor.appendChild(fila);

    // Actualizo la etiqueta de su video solo si ya estamos conectados
    // (si sigue "conectando..." o fallo, ese estado debe seguir visible)
    const etiqueta = document.getElementById('etiqueta-' + u.id);
    const pc = conexiones[u.id];
    if (etiqueta && pc && pc.connectionState === 'connected') etiqueta.textContent = u.nombre;
  });
});

// Aplica el ensordecido a todos los videos remotos.
// Unica "fuente de la verdad" del silencio: siempre se calcula desde cero.
function aplicarSilencios() {
  document.querySelectorAll('#videos video').forEach((video) => {
    const id = video.id.replace('video-', '');
    if (id === 'yo') return; // mi video siempre queda silenciado (eco)
    video.muted = ensordecido;
    if (video.paused && video.srcObject) video.play().catch(() => {});
  });
}

// El profesor cambio mi microfono (apagar o reactivar): aplico y aviso a todos
socket.on('cambiaron-tu-mic', (encendido) => {
  const pista = miStream && miStream.getAudioTracks()[0];
  if (pista) {
    pista.enabled = encendido;
    socket.emit('estado-mic', encendido);
  }
});

// El profesor cambio mi ESCUCHA (quitar o devolver): aplico y aviso a todos
socket.on('cambiaron-tu-audio', (encendido) => {
  ensordecido = !encendido;
  aplicarSilencios();
  socket.emit('estado-audio', encendido);
});

// ============================================================
// 4. CHAT
// ============================================================
document.getElementById('formChat').addEventListener('submit', (evento) => {
  evento.preventDefault();
  const campo = document.getElementById('textoChat');
  const texto = campo.value.trim();
  if (!texto) return;
  socket.emit('chat', texto);
  campo.value = '';
});

socket.on('chat', ({ nombre, texto }) => {
  const mensajes = document.getElementById('mensajes');
  const div = document.createElement('div');
  div.className = 'mensaje';

  const autor = document.createElement('span');
  autor.className = 'autor';
  autor.textContent = nombre + ': ';

  div.appendChild(autor);
  div.appendChild(document.createTextNode(texto));
  mensajes.appendChild(div);
  mensajes.scrollTop = mensajes.scrollHeight; // baja al ultimo mensaje
});

// ============================================================
// 5. PIZARRA ELECTRONICA
// ============================================================
const canvas = document.getElementById('pizarra');
const ctx = canvas.getContext('2d');

let herramienta = null;   // 'mano' | 'circulo' | 'cuadrado' | 'triangulo' | 'texto' | 'linea' | 'pincel' | 'borrador'
let inicio = null;        // punto donde empezo el arrastre
let trazo = null;         // puntos del pincel/borrador mientras se arrastra
let tipoTrazo = null;     // 'pincel' o 'borrador'
let seleccion = null;     // figura agarrada con la mano
let arrastre = null;      // { modo: 'mover' | 'tamano', x, y } ultimo punto del arrastre
const figuras = [];       // todo lo dibujado
const cacheImagenes = {}; // dataURL -> objeto Image ya cargado

// Seleccion de herramienta
document.querySelectorAll('.herramienta[data-tipo]').forEach((boton) => {
  boton.addEventListener('click', () => {
    herramienta = boton.dataset.tipo;
    document.querySelectorAll('.herramienta').forEach((b) => b.classList.remove('activa'));
    boton.classList.add('activa');
    seleccion = null; // al cambiar de herramienta se suelta la figura agarrada
    canvas.style.cursor = herramienta === 'mano' ? 'grab' : 'crosshair';
    redibujarTodo();
  });
});

// Insertar imagen: abre el selector de archivos
document.getElementById('btnImagen').addEventListener('click', () => {
  document.getElementById('archivoImagen').click();
});

document.getElementById('archivoImagen').addEventListener('change', (evento) => {
  const archivo = evento.target.files[0];
  if (!archivo) return;

  // FileReader convierte la imagen a dataURL (texto base64)
  // para poder enviarla por el socket a los demas.
  const lector = new FileReader();
  lector.onload = () => {
    const img = new Image();
    img.onload = () => {
      // La escalo para que quepa (maximo 300px) conservando la proporcion
      const escala = Math.min(300 / img.width, 300 / img.height, 1);
      const ancho = img.width * escala;
      const alto = img.height * escala;
      publicarFigura({
        tipo: 'imagen',
        x0: (canvas.width - ancho) / 2,
        y0: (canvas.height - alto) / 2,
        ancho,
        alto,
        dataURL: lector.result
      });
    };
    img.src = lector.result;
  };
  lector.readAsDataURL(archivo);
  evento.target.value = ''; // permite volver a elegir el mismo archivo
});

// Convierte la posicion del mouse a coordenadas del canvas
// (el canvas puede estar escalado por CSS, por eso la regla de tres)
function posicionEnCanvas(evento) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (evento.clientX - rect.left) * (canvas.width / rect.width),
    y: (evento.clientY - rect.top) * (canvas.height / rect.height)
  };
}

canvas.addEventListener('mousedown', (evento) => {
  if (miRol !== 'prof' || !herramienta) return;

  const punto = posicionEnCanvas(evento);

  // La mano: agarrar una figura para moverla, estirarla o rotarla
  if (herramienta === 'mano') {
    // primero pruebo las manijas de la seleccion actual: rotar y estirar
    if (seleccion && enManijaRotacion(seleccion, punto)) {
      arrastre = { modo: 'rotar', x: punto.x, y: punto.y };
      return;
    }
    if (seleccion && enTirador(seleccion, punto)) {
      arrastre = { modo: 'tamano', x: punto.x, y: punto.y };
      return;
    }
    // luego busco que figura esta bajo el clic, de la mas reciente a la mas vieja
    seleccion = null;
    for (let i = figuras.length - 1; i >= 0; i--) {
      if (figuras[i].tipo === 'borrador') continue; // los trazos de borrador no se agarran
      // si la figura esta rotada, "des-roto" el clic antes de comparar con su caja
      if (dentroDeCaja(puntoLocal(figuras[i], punto), cajaDeFigura(figuras[i]))) {
        seleccion = figuras[i];
        arrastre = { modo: 'mover', x: punto.x, y: punto.y };
        break;
      }
    }
    redibujarTodo(); // muestra (o quita) el marco de seleccion
    return;
  }

  // El texto no se arrastra: se escribe donde se hizo clic
  if (herramienta === 'texto') {
    const texto = prompt('Texto:');
    if (texto) publicarFigura({ tipo: 'texto', x0: punto.x, y0: punto.y, texto });
    return;
  }

  // El pincel y el borrador guardan TODOS los puntos por donde pasa el mouse.
  // El borrador es un pincel blanco y grueso: como el fondo es blanco, "borra".
  if (herramienta === 'pincel' || herramienta === 'borrador') {
    trazo = [punto];
    tipoTrazo = herramienta;
    return;
  }

  inicio = punto;
});

// Vista previa mientras se arrastra: redibujo todo + la figura temporal
canvas.addEventListener('mousemove', (evento) => {
  // Mano: muevo, estiro o roto la figura agarrada segun el modo del arrastre
  if (arrastre && seleccion) {
    const punto = posicionEnCanvas(evento);
    if (arrastre.modo === 'rotar') {
      // angulo desde el centro de la figura hacia el mouse;
      // el +90° es porque la manija descansa ARRIBA del centro
      const c = cajaDeFigura(seleccion);
      seleccion.rot = Math.atan2(punto.y - (c.y + c.h / 2), punto.x - (c.x + c.w / 2)) + Math.PI / 2;
    } else if (arrastre.modo === 'mover') {
      moverFigura(seleccion, punto.x - arrastre.x, punto.y - arrastre.y);
    } else {
      // tamano: el arrastre se traduce al marco local (sin rotacion) de la figura
      const pl = puntoLocal(seleccion, punto);
      const al = puntoLocal(seleccion, arrastre);
      escalarFigura(seleccion, pl.x - al.x, pl.y - al.y);
    }
    arrastre.x = punto.x;
    arrastre.y = punto.y;
    redibujarTodo();
    return;
  }

  // Pincel/borrador: dibujo solo el segmento nuevo (no hace falta redibujar todo)
  if (trazo) {
    const punto = posicionEnCanvas(evento);
    const ultimo = trazo[trazo.length - 1];
    ctx.strokeStyle = tipoTrazo === 'borrador' ? '#ffffff' : '#1d4ed8';
    ctx.lineWidth = tipoTrazo === 'borrador' ? 24 : 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ultimo.x, ultimo.y);
    ctx.lineTo(punto.x, punto.y);
    ctx.stroke();
    trazo.push(punto);
    return;
  }

  if (!inicio) return;
  const punto = posicionEnCanvas(evento);
  redibujarTodo();
  dibujarFigura({ tipo: herramienta, x0: inicio.x, y0: inicio.y, x1: punto.x, y1: punto.y });
});

canvas.addEventListener('mouseup', (evento) => {
  // Al soltar la mano, la figura ya editada se publica a los demas
  if (arrastre && seleccion) {
    socket.emit('figura-editada', seleccion);
    arrastre = null; // la figura sigue seleccionada, lista para otro ajuste
    return;
  }

  // Al soltar el pincel/borrador, el trazo completo se publica a los demas
  if (trazo) {
    if (trazo.length > 1) publicarFigura({ tipo: tipoTrazo, puntos: trazo });
    trazo = null;
    return;
  }

  if (!inicio) return;
  const punto = posicionEnCanvas(evento);
  publicarFigura({ tipo: herramienta, x0: inicio.x, y0: inicio.y, x1: punto.x, y1: punto.y });
  inicio = null;
});

// Guarda la figura, la dibuja y la envia a los demas.
// El id unico permite despues referirse a ella para moverla o estirarla.
function publicarFigura(figura) {
  figura.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  figuras.push(figura);
  redibujarTodo();
  socket.emit('figura', figura);
}

// Llega una figura dibujada por otro usuario
socket.on('figura', (figura) => {
  figuras.push(figura);
  redibujarTodo();
});

// Otro usuario movio o redimensiono una figura: la reemplazo por su id
socket.on('figura-editada', (figura) => {
  const indice = figuras.findIndex((f) => f.id === figura.id);
  if (indice !== -1) figuras[indice] = figura;
  redibujarTodo();
});

// Al entrar tarde, recibo todo lo que ya estaba dibujado
socket.on('historial-pizarra', (historial) => {
  figuras.push(...historial);
  redibujarTodo();
});

function redibujarTodo() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  figuras.forEach(dibujarFigura);
  dibujarSeleccion();
}

// Marco punteado + tirador de tamano + manija de rotacion de la seleccion.
// El marco se dibuja rotado igual que la figura, para que la envuelva siempre.
function dibujarSeleccion() {
  if (!seleccion || herramienta !== 'mano') return;
  const c = cajaDeFigura(seleccion);
  const cx = c.x + c.w / 2;
  const cy = c.y + c.h / 2;

  ctx.save();
  if (seleccion.rot) {
    ctx.translate(cx, cy);
    ctx.rotate(seleccion.rot);
    ctx.translate(-cx, -cy);
  }

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(c.x - 4, c.y - 4, c.w + 8, c.h + 8);
  ctx.setLineDash([]);

  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(c.x + c.w - 2, c.y + c.h - 2, 10, 10); // tirador de tamano

  // manija de rotacion: palito + circulo arriba del marco
  ctx.beginPath();
  ctx.moveTo(cx, c.y - 4);
  ctx.lineTo(cx, c.y - 18);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, c.y - 24, 6, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

// ------------------------------------------------------------
// Geometria de la mano: caja envolvente, mover y estirar
// ------------------------------------------------------------

// Caja envolvente {x, y, w, h} de una figura: el rectangulo que la contiene
function cajaDeFigura(f) {
  switch (f.tipo) {
    case 'circulo': {
      const radio = Math.hypot(f.x1 - f.x0, f.y1 - f.y0);
      return { x: f.x0 - radio, y: f.y0 - radio, w: radio * 2, h: radio * 2 };
    }
    case 'pincel':
    case 'borrador': {
      const xs = f.puntos.map((p) => p.x);
      const ys = f.puntos.map((p) => p.y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
    }
    case 'texto': {
      const tam = f.tam || 22;
      ctx.font = tam + 'px sans-serif';
      return { x: f.x0, y: f.y0 - tam, w: ctx.measureText(f.texto).width, h: tam * 1.2 };
    }
    case 'imagen':
      return { x: f.x0, y: f.y0, w: f.ancho, h: f.alto };
    default: { // cuadrado, triangulo, linea: la caja entre inicio y fin del arrastre
      const x = Math.min(f.x0, f.x1);
      const y = Math.min(f.y0, f.y1);
      return { x, y, w: Math.abs(f.x1 - f.x0), h: Math.abs(f.y1 - f.y0) };
    }
  }
}

// El punto esta dentro de la caja? (con margen para figuras delgadas)
function dentroDeCaja(p, c, margen = 6) {
  return p.x >= c.x - margen && p.x <= c.x + c.w + margen &&
         p.y >= c.y - margen && p.y <= c.y + c.h + margen;
}

// El punto esta sobre el tirador (esquina inferior derecha de la seleccion)?
function enTirador(f, p) {
  const c = cajaDeFigura(f);
  const pl = puntoLocal(f, p);
  return Math.abs(pl.x - (c.x + c.w)) <= 12 && Math.abs(pl.y - (c.y + c.h)) <= 12;
}

// El punto esta sobre la manija de rotacion (el circulo arriba del marco)?
function enManijaRotacion(f, p) {
  const c = cajaDeFigura(f);
  const pl = puntoLocal(f, p);
  return Math.hypot(pl.x - (c.x + c.w / 2), pl.y - (c.y - 24)) <= 12;
}

// Rota un punto alrededor de un centro dado, cierto angulo (en radianes)
function rotarPunto(p, cx, cy, angulo) {
  const cos = Math.cos(angulo);
  const sin = Math.sin(angulo);
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: cx + dx * cos - dy * sin, y: cy + dx * sin + dy * cos };
}

// Traduce un punto del canvas al marco "local" de la figura:
// le deshace la rotacion, para poder comparar contra la caja sin rotar
function puntoLocal(f, p) {
  if (!f.rot) return p;
  const c = cajaDeFigura(f);
  return rotarPunto(p, c.x + c.w / 2, c.y + c.h / 2, -f.rot);
}

// Desplaza todos los puntos que definen la figura
function moverFigura(f, dx, dy) {
  if (f.tipo === 'pincel' || f.tipo === 'borrador') {
    f.puntos.forEach((p) => { p.x += dx; p.y += dy; });
    return;
  }
  f.x0 += dx;
  f.y0 += dy;
  if (f.x1 !== undefined) { f.x1 += dx; f.y1 += dy; }
}

// Estira la figura arrastrando su esquina inferior derecha:
// la esquina superior izquierda de la caja queda fija y todo
// lo demas se escala proporcionalmente respecto a ella
function escalarFigura(f, dx, dy) {
  const c = cajaDeFigura(f);
  if ((c.w > 1 && c.w + dx < 15) || (c.h > 1 && c.h + dy < 15)) return; // tamano minimo
  const sx = c.w > 1 ? (c.w + dx) / c.w : 1;
  const sy = c.h > 1 ? (c.h + dy) / c.h : 1;
  const ex = (x) => c.x + (x - c.x) * sx;
  const ey = (y) => c.y + (y - c.y) * sy;

  if (f.tipo === 'pincel' || f.tipo === 'borrador') {
    f.puntos.forEach((p) => { p.x = ex(p.x); p.y = ey(p.y); });
    return;
  }
  if (f.tipo === 'imagen') {
    f.x0 = ex(f.x0);
    f.y0 = ey(f.y0);
    f.ancho *= sx;
    f.alto *= sy;
    return;
  }
  if (f.tipo === 'texto') {
    f.tam = Math.max(10, Math.round((f.tam || 22) * sy)); // el texto escala su letra
    return;
  }
  f.x0 = ex(f.x0);
  f.y0 = ey(f.y0);
  if (f.x1 !== undefined) { f.x1 = ex(f.x1); f.y1 = ey(f.y1); }
}

// Dibuja UNA figura segun su tipo
function dibujarFigura(f) {
  ctx.save();

  // Si la figura esta rotada, giro el "papel" alrededor de su centro,
  // la dibujo normal, y el ctx.restore() del final endereza el papel.
  // Asi la rotacion funciona para TODOS los tipos sin tocar su geometria.
  if (f.rot) {
    const c = cajaDeFigura(f);
    ctx.translate(c.x + c.w / 2, c.y + c.h / 2);
    ctx.rotate(f.rot);
    ctx.translate(-(c.x + c.w / 2), -(c.y + c.h / 2));
  }

  ctx.strokeStyle = '#1d4ed8';
  ctx.fillStyle = '#1d4ed8';
  ctx.lineWidth = 2;

  switch (f.tipo) {
    case 'circulo': {
      // centro donde empezo el arrastre, radio hasta donde solto
      const radio = Math.hypot(f.x1 - f.x0, f.y1 - f.y0);
      ctx.beginPath();
      ctx.arc(f.x0, f.y0, radio, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'cuadrado':
      ctx.strokeRect(f.x0, f.y0, f.x1 - f.x0, f.y1 - f.y0);
      break;
    case 'triangulo':
      // vertice arriba al centro, base abajo
      ctx.beginPath();
      ctx.moveTo((f.x0 + f.x1) / 2, f.y0);
      ctx.lineTo(f.x1, f.y1);
      ctx.lineTo(f.x0, f.y1);
      ctx.closePath();
      ctx.stroke();
      break;
    case 'linea':
      ctx.beginPath();
      ctx.moveTo(f.x0, f.y0);
      ctx.lineTo(f.x1, f.y1);
      ctx.stroke();
      break;
    case 'pincel':
    case 'borrador':
      if (f.tipo === 'borrador') {
        ctx.strokeStyle = '#ffffff'; // blanco sobre fondo blanco = borrar
        ctx.lineWidth = 24;
      }
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(f.puntos[0].x, f.puntos[0].y);
      f.puntos.forEach((p) => ctx.lineTo(p.x, p.y));
      ctx.stroke();
      break;
    case 'texto':
      ctx.font = (f.tam || 22) + 'px sans-serif'; // tam cambia al estirar con la mano
      ctx.fillText(f.texto, f.x0, f.y0);
      break;
    case 'imagen': {
      let img = cacheImagenes[f.dataURL];
      if (!img) {
        img = new Image();
        img.onload = redibujarTodo; // cuando cargue, se redibuja todo
        img.src = f.dataURL;
        cacheImagenes[f.dataURL] = img;
      }
      if (img.complete) ctx.drawImage(img, f.x0, f.y0, f.ancho, f.alto);
      break;
    }
  }

  ctx.restore();
}
