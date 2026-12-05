const logger = require('../config/logger');
const jwt = require('jsonwebtoken');

const MAX_USERS_PER_ROOM = 60;
const MAX_TOTAL_CONNECTIONS = 2000;

/** Room titles are stored uppercase; always normalize join/create names the same way. */
const normalizeRoomTitle = (title) =>
  typeof title === 'string' ? title.trim().toUpperCase() : '';

const setupWebsocket = (io, { rooms, verifyToken = token => jwt.verify(token, process.env.JWT_SECRET) } = {}) => {
  let totalConnections = 0;
  const liveRooms = new Map();
  const ownerChannel = ownerId => `teacher-rooms:${ownerId}`;
  const describeRoom = room => ({
    roomId: room.roomId,
    // quizId alone means the teacher opened the room and a launch is pending or active
    quizId: room.quizId,
    quizTitle: room.quiz?.quizTitle,
    launchId: room.quiz?.launchId,
    participantCount: [...room.students.values()].filter(student => student.isConnected).length,
  });
  const publishRoom = room => {
    const current = liveRooms.get(room.roomId);
    if (!current || current === room) io.to(ownerChannel(room.ownerId)).emit('room-status', describeRoom(room));
  };

  function getLiveRoom(roomRecord, roomId) {
    let room = liveRooms.get(roomId);
    if (room?.deleting) return null;
    if (!room) {
      room = { roomId, ownerId: roomRecord.userId, channel: `quiz-room:${roomId}`, teachers: new Set(), students: new Map() };
      liveRooms.set(roomId, room);
    }
    room.title = normalizeRoomTitle(roomRecord.title);
    return room;
  }

  function releaseRoom(room) {
    if (room.deleting || room.quiz || room.teachers.size) return;
    room.quizId = undefined;
    if (liveRooms.get(room.roomId) === room && !describeRoom(room).participantCount) liveRooms.delete(room.roomId);
  }

  io.on('connection', socket => {
    if (totalConnections >= MAX_TOTAL_CONNECTIONS) {
      socket.emit('join-failure', 'Le nombre maximum de connexions a été atteint');
      socket.disconnect(true);
      return;
    }
    totalConnections++;
    let attachedRoom;
    let roomRequest = 0;
    let watchedOwner;

    function notifyTeachers(room, event, payload) {
      if (room.teachers.size) socket.to([...room.teachers]).emit(event, payload);
    }

    function leaveRoom() {
      if (!attachedRoom) return;
      const room = attachedRoom;
      attachedRoom = undefined;
      room.teachers.delete(socket.id);
      const student = room.students.get(socket.id);
      if (student) {
        if (room.quiz) student.isConnected = false;
        else room.students.delete(socket.id);
        notifyTeachers(room, 'user-disconnected', socket.id);
      }
      socket.leave(room.channel);
      releaseRoom(room);
      publishRoom(room);
    }

    function joinManagedRoom(room) {
      if (attachedRoom !== room) leaveRoom();
      attachedRoom = room;
      socket.join(room.channel);
    }

    function sendRoomState(room) {
      const students = [...room.students.values()];
      if (room.quiz) socket.emit('create-success', room.title, { ...room.quiz, students });
      else if (students.length) socket.emit('create-success', room.title, null, students);
      else socket.emit('create-success', room.title);
    }

    function clearQuiz(room) {
      room.quiz = undefined;
      room.quizId = undefined;
      for (const [id, student] of room.students) {
        if (student.isConnected) student.answers = [];
        else room.students.delete(id);
      }
      for (const teacherId of room.teachers) {
        const teacher = io.sockets.sockets.get(teacherId);
        if (teacherId !== socket.id) teacher?.emit('teacher-quiz-ended');
        teacher?.leave(room.channel);
      }
      room.teachers.clear();
      io.to(room.channel).emit('end-quiz');
    }

    socket.on('watch-rooms', () => {
      let ownerId;
      try {
        ownerId = verifyToken(socket.handshake.auth?.token).userId;
      } catch {
        return;
      }
      if (typeof ownerId !== 'string' || !ownerId) return;
      if (watchedOwner && watchedOwner !== ownerId) socket.leave(ownerChannel(watchedOwner));
      watchedOwner = ownerId;
      socket.join(ownerChannel(ownerId));
      socket.emit('room-statuses', [...liveRooms.values()].filter(room => room.ownerId === ownerId).map(describeRoom));
    });

    socket.on('create-room', async request => {
      if (!rooms && typeof request === 'string' && request) {
        const roomName = normalizeRoomTitle(request);
        if (!roomName) return;
        if (io.sockets.adapter.rooms.has(roomName)) {
          socket.emit('create-failure', `La salle ${roomName} existe déjà.`);
        } else {
          socket.join(roomName);
          socket.emit('create-success', roomName);
        }
        return;
      }

      const requestId = ++roomRequest;
      try {
        const owner = verifyToken(socket.handshake.auth?.token);
        const { roomId, quizId, resumeOnly, replacement } = request ?? {};
        const record = typeof roomId === 'string' && await rooms?.getContent(roomId);
        if (!socket.connected || requestId !== roomRequest) return;
        if (!record || record.userId !== owner.userId || typeof quizId !== 'string' || !quizId) {
          socket.emit('create-failure', 'Vous ne pouvez pas ouvrir cette salle.');
          return;
        }

        const room = getLiveRoom(record, record._id.toString());
        if (!room) {
          socket.emit('create-failure', 'Vous ne pouvez pas ouvrir cette salle.');
          return;
        }
        if (replacement && resumeOnly === false) {
          const { expectedLaunchId, launchId, mode, questions, quizTitle } = replacement;
          if (typeof expectedLaunchId !== 'string' || !expectedLaunchId || typeof launchId !== 'string' || !launchId ||
              launchId === expectedLaunchId || !['teacher', 'student'].includes(mode) ||
              !Array.isArray(questions) || !questions.length || questions.some(item => !item?.question?.id)) {
            socket.emit('create-failure', 'Impossible de lancer ce questionnaire.');
            return;
          }
          if (liveRooms.get(room.roomId) !== room || room.deleting || room.quiz?.launchId !== expectedLaunchId) {
            socket.emit('create-failure', 'L’état de cette salle a changé. Vérifiez le quiz en cours avant de le remplacer.', 'room-busy');
            return;
          }

          clearQuiz(room);
          joinManagedRoom(room);
          room.quizId = quizId;
          room.quiz = { mode, questions, quizTitle, launchId, currentQuestion: questions[0] };
          room.teachers.add(socket.id);
          socket.to(room.channel).emit(`launch-${mode}-mode`, { questions, quizTitle, launchId });
          if (mode === 'teacher') socket.to(room.channel).emit('next-question', questions[0]);
          publishRoom(room);
          sendRoomState(room);
          return;
        }
        if (room.deleting) {
          socket.emit('create-failure', 'Vous ne pouvez pas ouvrir cette salle.');
          return;
        }
        if (resumeOnly && (!room.quiz || room.quizId !== quizId)) {
          releaseRoom(room);
          socket.emit('create-failure', `Le quiz de la salle ${room.title} n’est plus en cours.`);
          return;
        }
        if (room.quizId && (resumeOnly === false || room.quizId !== quizId)) {
          socket.emit('create-failure', `Un quiz est déjà en cours dans la salle ${room.title}. Choisissez une autre salle.`, 'room-busy');
          return;
        }
        joinManagedRoom(room);
        room.quizId = quizId;
        room.teachers.add(socket.id);
        publishRoom(room);
        sendRoomState(room);
      } catch {
        if (requestId === roomRequest) socket.emit('create-failure', 'Impossible d’ouvrir cette salle. Vérifiez votre connexion.');
      }
    });

    socket.on('join-room', async (request = {}) => {
      const { enteredRoomName, username, roomId } = request ?? {};
      // Teachers/students may paste lowercase join links; always match stored uppercase titles.
      const roomName = normalizeRoomTitle(enteredRoomName);
      const requestId = ++roomRequest;
      let room;

      if (rooms) {
        let record;
        try {
          if (typeof roomId === 'string' && roomId) {
            record = await rooms.getContent(roomId);
          } else if (roomName) {
            const matches = await rooms.findByTitle(roomName);
            if (!socket.connected || requestId !== roomRequest) return;
            if (matches.length > 1) {
              socket.emit('join-failure', 'Plusieurs salles portent ce nom. Utilisez le lien de participation du professeur.');
              return;
            }
            [record] = matches;
          }
        } catch {
          if (requestId === roomRequest) socket.emit('join-failure', 'Impossible de rejoindre cette salle. Veuillez réessayer.');
          return;
        }
        if (!socket.connected || requestId !== roomRequest) return;
        if (!record) {
          socket.emit('join-failure', "Le nom de la salle n'existe pas");
          return;
        }
        room = getLiveRoom(record, record._id.toString());
        if (!room) {
          socket.emit('join-failure', "Le nom de la salle n'existe pas");
          return;
        }
      } else if (!io.sockets.adapter.rooms.has(roomName)) {
        socket.emit('join-failure', "Le nom de la salle n'existe pas");
        return;
      }

      const channel = room?.channel ?? roomName;
      const members = io.sockets.adapter.rooms.get(channel);
      if (!members?.has(socket.id) && (members?.size ?? 0) - (room?.teachers.size ?? 0) >= MAX_USERS_PER_ROOM) {
        socket.emit('join-failure', 'La salle est remplie');
        return;
      }
      // Roster entries are per socket session. Display names can be shared by different students.
      // A reconnect starts a new entry, and teachers can still see answers from the disconnected
      // entry until the quiz ends or is replaced.
      const existing = room?.students.get(socket.id);
      const student = existing ?? { id: socket.id, name: username, room: room?.title ?? roomName, answers: [], isConnected: true };
      if (room) {
        joinManagedRoom(room);
        room.students.set(socket.id, student);
        if (!existing) notifyTeachers(room, 'user-joined', student);
      } else {
        socket.join(channel);
        socket.to(channel).emit('user-joined', student);
        socket.emit('join-success', roomName);
        return;
      }
      socket.emit('join-success', room.title, { roomId: room.roomId, active: Boolean(room.quiz) });
      if (room.quiz) {
        const { mode, questions, quizTitle, launchId, currentQuestion } = room.quiz;
        socket.emit(`launch-${mode}-mode`, { questions, quizTitle, launchId });
        if (mode === 'teacher') socket.emit('next-question', currentQuestion);
      }
      publishRoom(room);
    });

    socket.on('next-question', ({ roomName, question, launchId }) => {
      const room = attachedRoom;
      if (rooms) {
        if (!room?.teachers.has(socket.id) || !room.quiz || (launchId && launchId !== room.quiz.launchId)) return;
        const saved = room.quiz.questions.find(item => item.question.id === question?.question?.id);
        if (!saved) return;
        room.quiz.currentQuestion = saved;
        if (room.quiz.mode === 'teacher') socket.to(room.channel).emit('next-question', saved);
      } else socket.to(roomName).emit('next-question', question);
    });

    for (const mode of ['teacher', 'student']) {
      const event = `launch-${mode}-mode`;
      socket.on(event, ({ roomName, questions, quizTitle, launchId }) => {
        const room = attachedRoom;
        if (rooms) {
          if (!room?.teachers.has(socket.id) || room.deleting || !Array.isArray(questions) || !questions.length ||
              questions.some(item => !item?.question?.id)) return;
          if (room.quiz) {
            sendRoomState(room);
            return;
          }
          room.quiz = { mode, questions, quizTitle, launchId, currentQuestion: questions[0] };
          socket.to(room.channel).emit(event, { questions, quizTitle, launchId });
          publishRoom(room);
        } else socket.to(roomName).emit(event, { questions, quizTitle, launchId });
      });
    }

    socket.on('end-quiz', ({ roomName, launchId }, acknowledge) => {
      const room = attachedRoom;
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {};
      if (!rooms) {
        socket.to(roomName).emit('end-quiz');
        ack(true);
        io.in(roomName).disconnectSockets(true);
        return;
      }
      if (!room?.teachers.has(socket.id) || !room.quiz || (launchId && room.quiz.launchId !== launchId)) {
        ack(false);
        return;
      }
      clearQuiz(room);
      attachedRoom = undefined;
      releaseRoom(room);
      publishRoom(room);
      ack(true);
    });

    socket.on('submit-answer', (submission, acknowledge) => {
      const { roomName, answer, idQuestion, launchId } = submission ?? {};
      let username = submission?.username;
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {};
      const room = attachedRoom;
      if (rooms) {
        const student = room?.students.get(socket.id);
        if (!student?.isConnected || !room.quiz || (launchId && launchId !== room.quiz.launchId) ||
            !Array.isArray(answer) || !room.quiz.questions.some(item => Number(item.question.id) === idQuestion)) {
          ack(false);
          return;
        }
        student.answers = student.answers.filter(entry => entry.idQuestion !== idQuestion);
        student.answers.push({ answer, idQuestion });
        username = student.name;
      } else if (typeof roomName !== 'string' || !socket.rooms.has(roomName)) {
        ack(false);
        return;
      }
      const payload = { idUser: socket.id, username, answer, idQuestion };
      if (!rooms) socket.to(roomName).emit('submit-answer-room', payload);
      else if (room.teachers.size) io.to([...room.teachers]).emit('submit-answer-room', payload);
      ack(true);
    });

    socket.on('message', data => logger.info('Message received', { socketId: socket.id, data }));
    socket.on('disconnecting', leaveRoom);
    socket.on('disconnect', () => {
      totalConnections--;
      if (!rooms) {
        for (const [roomName] of io.sockets.adapter.rooms) {
          if (roomName !== socket.id) io.to(roomName).emit('user-disconnected', socket.id);
        }
      }
    });
  });

  return {
    isQuizRunning: roomId => Boolean(liveRooms.get(roomId)?.quizId),
    renameRoom: (roomId, title) => {
      const room = liveRooms.get(roomId);
      const normalizedTitle = normalizeRoomTitle(title);
      if (!room || room.deleting || !normalizedTitle) return;
      room.title = normalizedTitle;
      for (const student of room.students.values()) student.room = room.title;
      publishRoom(room);
    },
    // Claim the live-room slot before async DB deletion so a concurrent launch cannot
    // attach a quiz to a room whose database record is about to disappear.
    claimForDeletion: roomId => {
      const room = liveRooms.get(roomId);
      if (room?.deleting || room?.quizId || room?.quiz) return false;
      if (room) {
        room.deleting = true;
        return true;
      }
      liveRooms.set(roomId, {
        roomId,
        deleting: true,
        teachers: new Set(),
        students: new Map(),
        channel: `quiz-room:${roomId}`,
      });
      return true;
    },
    releaseDeletionClaim: roomId => {
      const room = liveRooms.get(roomId);
      if (!room?.deleting) return;
      const hasMembers = room.teachers.size || room.students.size || room.ownerId;
      if (!hasMembers) {
        liveRooms.delete(roomId);
        return;
      }
      room.deleting = false;
    },
    finalizeDeletion: roomId => {
      const room = liveRooms.get(roomId);
      if (!room) return;
      liveRooms.delete(roomId);
      io.to(room.channel).emit('room-deleted');
      io.in(room.channel).disconnectSockets(true);
    },
    // Kept for callers that only need to tear down an idle waiting room.
    closeWaitingRoom: roomId => {
      const room = liveRooms.get(roomId);
      if (!room || room.quiz || room.quizId) return;
      liveRooms.delete(roomId);
      io.to(room.channel).emit('room-deleted');
      io.in(room.channel).disconnectSockets(true);
    },
  };
};

module.exports = { setupWebsocket };
