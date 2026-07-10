// ============================================================================
// SERVIDOR DE SEÑALIZACION
// ============================================================================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10e6 }); // 10 MB para imagenes de la pizarra

app.use(express.static('public'));

const usuarios = {}; // socket.id -> { nombre, rol, micEncendido }
const figuras = [];  // historial de la pizarra: quien entra tarde la recibe completa

io.on('connection', (socket) => {

  // Un cliente entra a la sala con su nombre y rol (prof / estudiante)
  socket.on('entrar', ({ nombre, rol }) => {
    usuarios[socket.id] = { nombre, rol, micEncendido: true, audioEncendido: true };

    // Le digo quienes ya estaban: el les enviara una oferta a cada uno ①
    socket.emit('usuarios-existentes', listaDeUsuarios(socket.id));

    // Le mando todo lo que ya se ha dibujado en la pizarra
    socket.emit('historial-pizarra', figuras);

    // Todos actualizan su panel de participantes
    io.emit('lista-usuarios', listaDeUsuarios());
  });

  // ---- Señalizacion WebRTC: solo reenviamos el mensaje al destinatario ----
  socket.on('oferta', ({ para, descripcion }) => {
    io.to(para).emit('oferta', { de: socket.id, descripcion });
  });

  socket.on('respuesta', ({ para, descripcion }) => {
    io.to(para).emit('respuesta', { de: socket.id, descripcion });
  });

  socket.on('candidato-ice', ({ para, candidato }) => {
    io.to(para).emit('candidato-ice', { de: socket.id, candidato });
  });

  // ---- Pizarra: el prof dibuja una figura y se replica en todos ----
  socket.on('figura', (figura) => {
    figuras.push(figura);
    socket.broadcast.emit('figura', figura);
  });

  // ---- Pizarra: el prof movio o redimensiono una figura existente ----
  // Se actualiza tambien en el historial, para que quien entre tarde
  // la reciba ya en su posicion y tamano finales
  socket.on('figura-editada', (figura) => {
    const indice = figuras.findIndex((f) => f.id === figura.id);
    if (indice !== -1) figuras[indice] = figura;
    socket.broadcast.emit('figura-editada', figura);
  });

  // ---- Chat ----
  socket.on('chat', (texto) => {
    const usuario = usuarios[socket.id];
    if (usuario) io.emit('chat', { nombre: usuario.nombre, texto });
  });

  // ---- Estado del microfono (para el icono en el panel de participantes) ----
  socket.on('estado-mic', (encendido) => {
    if (usuarios[socket.id]) {
      usuarios[socket.id].micEncendido = encendido;
      io.emit('lista-usuarios', listaDeUsuarios());
    }
  });

  // ---- Estado de la escucha (para el icono de bocina en el panel) ----
  socket.on('estado-audio', (encendido) => {
    if (usuarios[socket.id]) {
      usuarios[socket.id].audioEncendido = encendido;
      io.emit('lista-usuarios', listaDeUsuarios());
    }
  });

  // ---- El profesor puede apagar o reencender el microfono de un estudiante ----
  // (el servidor valida el rol: un estudiante no puede mutear a nadie)
  socket.on('cambiar-mic-usuario', ({ id, encendido }) => {
    const yo = usuarios[socket.id];
    if (yo && yo.rol === 'prof') io.to(id).emit('cambiaron-tu-mic', encendido);
  });

  // ---- El profesor puede quitar o devolver la ESCUCHA a un estudiante ----
  // (quitarla = ese estudiante deja de oir a toda el aula)
  socket.on('cambiar-audio-usuario', ({ id, encendido }) => {
    const yo = usuarios[socket.id];
    if (yo && yo.rol === 'prof') io.to(id).emit('cambiaron-tu-audio', encendido);
  });

  socket.on('disconnect', () => {
    delete usuarios[socket.id];
    io.emit('usuario-salio', socket.id);
    io.emit('lista-usuarios', listaDeUsuarios());
  });
});

// Devuelve la lista de usuarios como arreglo; puede excluir a uno (el recien llegado)
function listaDeUsuarios(exceptoId) {
  return Object.entries(usuarios)
    .filter(([id]) => id !== exceptoId)
    .map(([id, u]) => ({ id, ...u }));
}

server.listen(3000, () => {
  console.log('Servidor de señalización en http://localhost:3000');
});
