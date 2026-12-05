const logger = require('../config/logger');
const jwt = require('jsonwebtoken');

const MAX_USERS_PER_ROOM = 60;
const MAX_TOTAL_CONNECTIONS = 2000;

const setupWebsocket = (io, { rooms, verifyToken = token => jwt.verify(token, process.env.JWT_SECRET) } = {}) => {
  let totalConnections = 0;
  // A live quiz outlives any individual socket, including the teacher's.
  const liveRooms = new Map();

  io.on("connection", (socket) => {
    if (totalConnections >= MAX_TOTAL_CONNECTIONS) {
      logger.warn("Connection limit reached. Disconnecting client", {
        socketId: socket.id,
        totalConnections,
        maxConnections: MAX_TOTAL_CONNECTIONS
      });
      socket.emit(
        "join-failure",
        "Le nombre maximum de connexions a été atteint"
      );
      socket.disconnect(true);
      return;
    }

    totalConnections++;
    logger.info("User connected", {
      socketId: socket.id,
      totalConnections
    });

    function sendRoomState(roomName, session) {
      const students = [...session.students.values()];
      if (session.quiz) {
        socket.emit("create-success", roomName, { ...session.quiz, students });
      } else if (students.length) {
        socket.emit("create-success", roomName, null, students);
      } else {
        socket.emit("create-success", roomName);
      }
    }

    socket.on("create-room", async (request) => {
      if (typeof request === 'object' && request !== null) {
        const { roomId, quizId, resumeOnly } = request;
        try {
          const owner = verifyToken(socket.handshake.auth?.token);
          const room = typeof roomId === 'string' && await rooms?.getContent(roomId);
          if (!room || room.userId !== owner.userId || typeof quizId !== 'string' || !quizId) {
            socket.emit("create-failure", "Vous ne pouvez pas ouvrir cette salle.");
            return;
          }
          if (!socket.connected) return;

          const roomName = room.title.toUpperCase();
          let session = liveRooms.get(roomName);
          if (session) {
            if (session.ownerId !== owner.userId || session.roomId !== roomId || session.quizId !== quizId) {
              socket.emit("create-failure", `Un autre quiz est déjà actif dans la salle ${roomName}.`);
              return;
            }
          } else {
            if (resumeOnly || io.sockets.adapter.rooms.has(roomName)) {
              socket.emit("create-failure", `Impossible de reprendre le quiz dans la salle ${roomName}.`);
              return;
            }
            session = { ownerId: owner.userId, roomId, quizId, teachers: new Set(), students: new Map() };
            liveRooms.set(roomName, session);
          }

          socket.join(roomName);
          session.teachers.add(socket.id);
          sendRoomState(roomName, session);
        } catch {
          socket.emit("create-failure", "Impossible d’ouvrir cette salle. Vérifiez votre connexion.");
        }
        return;
      }

      if (typeof request === 'string' && request) {
        if (rooms) {
          socket.emit("create-failure", "Connectez-vous pour ouvrir une salle.");
          return;
        }
        const roomName = request.toUpperCase();
        logger.logSocketEvent("create-room", socket.id, null, { roomName });
        if (!liveRooms.has(roomName) && !io.sockets.adapter.rooms.has(roomName)) {
          socket.join(roomName);
          socket.emit("create-success", roomName);
          logger.info("Room created successfully", { roomName, socketId: socket.id });
        } else {
          socket.emit("create-failure", `La salle ${roomName} existe déjà.`);
          logger.warn("Room creation failed: room already exists", { roomName, socketId: socket.id });
        }
      }
      reportSalles();
    });
    
    function reportSalles() {
      logger.debug("Existing rooms", { rooms: Array.from(io.sockets.adapter.rooms.keys()) });
    }

    socket.on("join-room", ({ enteredRoomName, username }) => {
      const roomToCheck = enteredRoomName.toUpperCase();
      const session = liveRooms.get(roomToCheck);
      logger.info("Join room request", { roomName: roomToCheck, username, socketId: socket.id });
      reportSalles();

      if (session || (!rooms && io.sockets.adapter.rooms.has(roomToCheck))) {
        logger.debug("Room exists", { roomName: roomToCheck });
        const clientsInRoom = io.sockets.adapter.rooms.get(roomToCheck)?.size ?? 0;

        if (clientsInRoom < MAX_USERS_PER_ROOM) {
          logger.debug("Room not full", { roomName: roomToCheck, clientsInRoom, maxUsers: MAX_USERS_PER_ROOM });
          const existingStudent = session?.students.get(socket.id);
          const newStudent = existingStudent ?? {
            id: socket.id,
            name: username,
            room: roomToCheck,
            answers: [],
            isConnected: true,
          };
          if (session) session.students.set(socket.id, newStudent);
          socket.join(roomToCheck);
          if (!existingStudent) socket.to(roomToCheck).emit("user-joined", newStudent);
          socket.emit("join-success", roomToCheck);
          if (session?.quiz) {
            const { mode, questions, quizTitle, launchId, currentQuestion } = session.quiz;
            socket.emit(`launch-${mode}-mode`, { questions, quizTitle, launchId });
            if (mode === 'teacher' && currentQuestion) socket.emit('next-question', currentQuestion);
          }
        } else {
          logger.warn("Room full", { roomName: roomToCheck, clientsInRoom, maxUsers: MAX_USERS_PER_ROOM });
          socket.emit("join-failure", "La salle est remplie");
        }
      } else {
        logger.warn("Room does not exist", { roomName: roomToCheck });
        socket.emit("join-failure", "Le nom de la salle n'existe pas");
      }
    });

    function quizAudience(roomName, recipientId) {
      if (recipientId === undefined) return socket.to(roomName);

      const members = io.sockets.adapter.rooms.get(roomName);
      if (members?.has(socket.id) && members.has(recipientId)) {
        return io.sockets.sockets.get(recipientId);
      }
    }

    socket.on("next-question", ({ roomName, question, recipientId, launchId }) => {
      const session = liveRooms.get(roomName);
      if (session) {
        if (!session.teachers.has(socket.id) || !session.quiz) return;
        if (launchId && launchId !== session.quiz.launchId) return;
        const savedQuestion = session.quiz.questions.find(item => item.question.id === question?.question?.id);
        if (!savedQuestion) return;
        if (recipientId === undefined) session.quiz.currentQuestion = savedQuestion;
        if (session.quiz.mode === 'teacher') quizAudience(roomName, recipientId)?.emit("next-question", savedQuestion);
        return;
      }
      if (rooms) return;
      logger.info("Next question", { roomName, questionId: question?.id, socketId: socket.id });
      logger.debug("Broadcasting question", { question });
      quizAudience(roomName, recipientId)?.emit("next-question", question);
    });

    for (const mode of ['teacher', 'student']) {
      const event = `launch-${mode}-mode`;
      socket.on(event, ({ roomName, questions, quizTitle, launchId, recipientId }) => {
        const session = liveRooms.get(roomName);
        if (session) {
          if (!session.teachers.has(socket.id) || recipientId !== undefined ||
              !Array.isArray(questions) || !questions.length || questions.some(item => !item?.question?.id)) return;
          if (session.quiz) {
            sendRoomState(roomName, session);
            return;
          }
          session.quiz = { mode, questions, quizTitle, launchId, currentQuestion: questions[0] };
        } else if (rooms) return;
        quizAudience(roomName, recipientId)?.emit(event, { questions, quizTitle, launchId });
      });
    }

    socket.on("end-quiz", ({ roomName }, acknowledge) => {
      const session = liveRooms.get(roomName);
      if (session ? !session.teachers.has(socket.id) : rooms) {
        if (typeof acknowledge === 'function') acknowledge(false);
        return;
      }
      liveRooms.delete(roomName);
      logger.info("Quiz ended", { roomName, socketId: socket.id });
      socket.to(roomName).emit("end-quiz");
      if (typeof acknowledge === 'function') acknowledge(true);
      io.in(roomName).disconnectSockets(true);
      reportSalles();
    });

    socket.on("message", (data) => {
      logger.info("Message received", { socketId: socket.id, data });
    });

    socket.on("disconnecting", () => {
      for (const roomName of socket.rooms) {
        const session = liveRooms.get(roomName);
        if (!session) continue;
        session.teachers.delete(socket.id);
        const student = session.students.get(socket.id);
        if (student) student.isConnected = false;
        socket.to(roomName).emit("user-disconnected", socket.id);
      }
    });

    socket.on("disconnect", () => {
      totalConnections--;
      logger.info("User disconnected", { socketId: socket.id, totalConnections });
      reportSalles();
      if (rooms) return;
 
      for (const [room] of io.sockets.adapter.rooms) {
        if (room !== socket.id && !liveRooms.has(room)) {
          io.to(room).emit("user-disconnected", socket.id);
        }
      }
    });

    socket.on("submit-answer", (submission, acknowledge) => {
      let { roomName, username, answer, idQuestion } = submission ?? {};
      if (typeof roomName !== 'string') {
        if (typeof acknowledge === 'function') acknowledge(false);
        return;
      }
      const roomNameUpper = roomName.toUpperCase();
      const session = liveRooms.get(roomNameUpper);
      if (session) {
        const student = session.students.get(socket.id);
        if (!student?.isConnected || !session.quiz || !Array.isArray(answer) ||
            !session.quiz.questions.some(item => Number(item.question.id) === idQuestion)) {
          if (typeof acknowledge === 'function') acknowledge(false);
          return;
        }
        student.answers = student.answers.filter(entry => entry.idQuestion !== idQuestion);
        student.answers.push({ answer, idQuestion });
        username = student.name;
      } else if (rooms || (typeof acknowledge === 'function' && !socket.rooms.has(roomName))) {
        if (typeof acknowledge === 'function') acknowledge(false);
        return;
      }
      const payload = {
        idUser: socket.id,
        username,
        answer,
        idQuestion,
      };
      if (!session) socket.to(roomName).emit("submit-answer-room", payload);
      else if (session.teachers.size) io.to([...session.teachers]).emit("submit-answer-room", payload);
      if (typeof acknowledge === 'function') acknowledge(true);
    });
  });
};

module.exports = { setupWebsocket };
