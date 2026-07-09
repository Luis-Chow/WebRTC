// ============================================================================
// SERVIDOR DE SEÑALIZACIÓN (Signaling Server) — pizarra #1
//
// Este servidor NO transmite video ni audio. Su único trabajo es "presentar"
// a los peers: reenvía la oferta (① solicita conexión), la respuesta
// (② acepta conexión) y los candidatos ICE para que los dos navegadores
// negocien su propia conexión directa entre pares.
// También sincroniza la pizarra, el chat y la lista de participantes.
// ============================================================================
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10e6 }); // 10 MB para imágenes de la pizarra

app.use(express.static('public'));

const usuarios = {}; // socket.id -> { nombre, rol, micEncendido }
const figuras = [];  // historial de la pizarra: quien entra tarde la recibe completa

io.on('connection', (socket) => {

  // Un cliente entra a la sala con su nombre y rol (prof / estudiante)
  socket.on('entrar', ({ nombre, rol }) => {
    usuarios[socket.id] = { nombre, rol, micEncendido: true };

    // Le digo quiénes ya estaban: él les enviará una oferta a cada uno ①
    socket.emit('usuarios-existentes', listaDeUsuarios(socket.id));

    // Le mando todo lo que ya se ha dibujado en la pizarra
    socket.emit('historial-pizarra', figuras);

    // Todos actualizan su panel de participantes
    io.emit('lista-usuarios', listaDeUsuarios());
  });

  // ---- Señalización WebRTC: solo reenviamos el mensaje al destinatario ----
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

  // ---- Chat ----
  socket.on('chat', (texto) => {
    const usuario = usuarios[socket.id];
    if (usuario) io.emit('chat', { nombre: usuario.nombre, texto });
  });

  // ---- Estado del micrófono (para el icono en el panel de participantes) ----
  socket.on('estado-mic', (encendido) => {
    if (usuarios[socket.id]) {
      usuarios[socket.id].micEncendido = encendido;
      io.emit('lista-usuarios', listaDeUsuarios());
    }
  });

  // ---- El profesor puede apagar o reencender el micrófono de un estudiante ----
  // (el servidor valida el rol: un estudiante no puede mutear a nadie)
  socket.on('cambiar-mic-usuario', ({ id, encendido }) => {
    const yo = usuarios[socket.id];
    if (yo && yo.rol === 'prof') io.to(id).emit('cambiaron-tu-mic', encendido);
  });

  socket.on('disconnect', () => {
    delete usuarios[socket.id];
    io.emit('usuario-salio', socket.id);
    io.emit('lista-usuarios', listaDeUsuarios());
  });
});

// Devuelve la lista de usuarios como arreglo; puede excluir a uno (el recién llegado)
function listaDeUsuarios(exceptoId) {
  return Object.entries(usuarios)
    .filter(([id]) => id !== exceptoId)
    .map(([id, u]) => ({ id, ...u }));
}

server.listen(3000, () => {
  console.log('Servidor de señalización en http://localhost:3000');
});
