// ============================================================================
// CLIENTE: videollamada WebRTC (pizarra #1) + pizarra electrónica (pizarra #2)
// ============================================================================

const socket = io(); // conexión con el Signaling Server

// STUN le dice a cada PC cuál es su IP/puerto público (flecha "IP/Port" de la
// pizarra #1). En la misma red local basta con esto: los peers se encuentran
// directo. TURN (el relay de la pizarra #1) solo haría falta en redes que
// bloquean la conexión directa; se agregaría aquí con sus credenciales.
const configuracionICE = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
};

let miNombre = '';
let miRol = 'estud';
let miStream = null;      // mi cámara + micrófono
const conexiones = {};    // id del peer -> RTCPeerConnection (una por cada par)
const nombres = {};       // id -> nombre (para etiquetar los videos)
const silenciados = new Set(); // peers cuyo audio silencié SOLO para mí (bocina)
let ensordecido = false;       // ensordecer: dejar de oír a TODOS (solo me afecta a mí)
let audioPendiente = false;    // hay videos cuyo audio quedó bloqueado por el autoplay

// El navegador permite el audio después de la primera interacción del usuario.
// En el primer clic (el que sea) re-aplicamos el silencio correcto a todos los
// videos. Este listener corre DESPUÉS del botón que se haya pulsado, así que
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

  // Pido cámara y micrófono ANTES de entrar, para que las pistas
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
// 2. SEÑALIZACIÓN — el "apretón de manos" de la pizarra #1
// ============================================================

// El servidor me dice quiénes ya estaban en la sala:
// yo les envío una OFERTA a cada uno = ① "solicita conexión"
socket.on('usuarios-existentes', (usuarios) => {
  usuarios.forEach(async (u) => {
    const pc = crearConexion(u.id);
    const oferta = await pc.createOffer();
    await pc.setLocalDescription(oferta);
    socket.emit('oferta', { para: u.id, descripcion: oferta });
  });
});

// Alguien nuevo me envió una oferta:
// le devuelvo una RESPUESTA = ② "acepta conexión"
socket.on('oferta', async ({ de, descripcion }) => {
  const pc = crearConexion(de);
  await pc.setRemoteDescription(descripcion);
  const respuesta = await pc.createAnswer();
  await pc.setLocalDescription(respuesta);
  socket.emit('respuesta', { para: de, descripcion: respuesta });
});

// El otro peer aceptó mi oferta: guardo su descripción y queda "establecido el vínculo"
socket.on('respuesta', async ({ de, descripcion }) => {
  await conexiones[de].setRemoteDescription(descripcion);
});

// Candidatos ICE: cada ruta posible (IP/puerto) que un peer descubre
// se la comparte al otro a través del servidor de señalización.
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

// Crea la conexión entre pares con un usuario específico
function crearConexion(idPeer) {
  const pc = new RTCPeerConnection(configuracionICE);
  conexiones[idPeer] = pc;

  // Su cajita de video aparece desde ya (oscura) para ver el progreso
  agregarVideo(idPeer, null, (nombres[idPeer] || 'Participante') + ' (conectando...)', false);

  // Diagnóstico: el estado de la conexión entre pares, visible en la etiqueta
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

  // Agrego MIS pistas de video y audio: esto es lo que el otro peer recibirá
  miStream.getTracks().forEach((pista) => pc.addTrack(pista, miStream));

  // Cada vez que ICE descubre una ruta, se la envío al otro peer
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
    // mi propio video va silenciado para no oírme (eco); los remotos
    // según el ensordecido o su bocina individual
    video.muted = esLocal || ensordecido || silenciados.has(id);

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
      video.muted = ensordecido || silenciados.has(id);
      video.play().catch(() => {
        // Chrome/Edge bloquean reproducir CON AUDIO sin interacción del
        // usuario, pero SIN audio siempre se permite: el video se ve de
        // inmediato y el primer clic reactivará el sonido (aplicarSilencios).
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

    // Bocina: silencia el audio de OTRO participante solo en mi PC
    if (!esYo) {
      const btnBocina = document.createElement('button');
      btnBocina.textContent = silenciados.has(u.id) ? '🔇' : '🔊';
      btnBocina.title = 'Silenciar a este participante para mí';
      btnBocina.addEventListener('click', () => {
        if (silenciados.has(u.id)) silenciados.delete(u.id);
        else silenciados.add(u.id);
        aplicarSilencios();
        btnBocina.textContent = silenciados.has(u.id) ? '🔇' : '🔊';
      });
      fila.appendChild(btnBocina);
    }

    // Micrófono: en mi fila es un botón para apagar/encender MI mic;
    // si soy profesor, en las filas de los demás es un botón para silenciarlos;
    // en cualquier otro caso solo muestra el estado que reportó ese usuario.
    if (esYo) {
      // Ensordecer: dejar de oír a todos (solo me afecta a mí)
      const btnEnsordecer = document.createElement('button');
      btnEnsordecer.textContent = ensordecido ? '🔇' : '🔊';
      btnEnsordecer.title = 'Ensordecer: dejar de oír a todos';
      btnEnsordecer.addEventListener('click', () => {
        ensordecido = !ensordecido;
        aplicarSilencios();
        btnEnsordecer.textContent = ensordecido ? '🔇' : '🔊';
      });
      fila.appendChild(btnEnsordecer);

      const btnMic = document.createElement('button');
      btnMic.textContent = u.micEncendido ? '🎤' : '⛔';
      btnMic.title = 'Encender/apagar mi micrófono';
      btnMic.addEventListener('click', () => {
        const pista = miStream.getAudioTracks()[0];
        pista.enabled = !pista.enabled; // apaga la pista: el otro peer deja de oírme
        socket.emit('estado-mic', pista.enabled);
      });
      fila.appendChild(btnMic);
    } else if (miRol === 'prof') {
      // Como profesor puedo apagar Y reencender el micrófono del participante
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
    // (si sigue "conectando..." o falló, ese estado debe seguir visible)
    const etiqueta = document.getElementById('etiqueta-' + u.id);
    const pc = conexiones[u.id];
    if (etiqueta && pc && pc.connectionState === 'connected') etiqueta.textContent = u.nombre;
  });
});

// Aplica a todos los videos remotos el ensordecido y las bocinas individuales.
// Única "fuente de la verdad" del silencio: siempre se calcula desde cero.
function aplicarSilencios() {
  document.querySelectorAll('#videos video').forEach((video) => {
    const id = video.id.replace('video-', '');
    if (id === 'yo') return; // mi video siempre queda silenciado (eco)
    video.muted = ensordecido || silenciados.has(id);
    if (video.paused && video.srcObject) video.play().catch(() => {});
  });
}

// El profesor cambió mi micrófono (apagar o reactivar): aplico y aviso a todos
socket.on('cambiaron-tu-mic', (encendido) => {
  const pista = miStream && miStream.getAudioTracks()[0];
  if (pista) {
    pista.enabled = encendido;
    socket.emit('estado-mic', encendido);
  }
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
  mensajes.scrollTop = mensajes.scrollHeight; // baja al último mensaje
});

// ============================================================
// 5. PIZARRA ELECTRÓNICA (pizarra #2)
//
// El Prof dibuja arrastrando el mouse. Cada figura terminada se envía
// por el socket y todos los demás la dibujan en su propio canvas.
// Guardamos todas las figuras en un arreglo para poder redibujar
// (necesario para la vista previa mientras se arrastra).
// ============================================================
const canvas = document.getElementById('pizarra');
const ctx = canvas.getContext('2d');

let herramienta = null;   // 'circulo' | 'cuadrado' | 'triangulo' | 'texto' | 'linea' | 'pincel'
let inicio = null;        // punto donde empezó el arrastre
let trazo = null;         // puntos del pincel/borrador mientras se arrastra
let tipoTrazo = null;     // 'pincel' o 'borrador'
const figuras = [];       // todo lo dibujado
const cacheImagenes = {}; // dataURL -> objeto Image ya cargado

// Selección de herramienta
document.querySelectorAll('.herramienta[data-tipo]').forEach((boton) => {
  boton.addEventListener('click', () => {
    herramienta = boton.dataset.tipo;
    document.querySelectorAll('.herramienta').forEach((b) => b.classList.remove('activa'));
    boton.classList.add('activa');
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
  // para poder enviarla por el socket a los demás.
  const lector = new FileReader();
  lector.onload = () => {
    const img = new Image();
    img.onload = () => {
      // La escalo para que quepa (máximo 300px) conservando la proporción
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

// Convierte la posición del mouse a coordenadas del canvas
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
  // Al soltar el pincel/borrador, el trazo completo se publica a los demás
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

// Guarda la figura, la dibuja y la envía a los demás
function publicarFigura(figura) {
  figuras.push(figura);
  redibujarTodo();
  socket.emit('figura', figura);
}

// Llega una figura dibujada por otro usuario
socket.on('figura', (figura) => {
  figuras.push(figura);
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
}

// Dibuja UNA figura según su tipo
function dibujarFigura(f) {
  ctx.strokeStyle = '#1d4ed8';
  ctx.fillStyle = '#1d4ed8';
  ctx.lineWidth = 2;

  switch (f.tipo) {
    case 'circulo': {
      // centro donde empezó el arrastre, radio hasta donde soltó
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
      // vértice arriba al centro, base abajo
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
      ctx.font = '22px sans-serif';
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
}
