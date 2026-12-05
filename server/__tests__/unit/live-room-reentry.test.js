const { setupWebsocket } = require('../../socket/socket');

jest.mock('../../config/logger');

describe('live room teacher re-entry', () => {
  const roomName = 'A4ROOM';
  const request = { roomId: 'room-id', quizId: 'quiz-id' };
  const questions = ['1', '2'].map(id => ({ question: { id } }));
  let connectSocket;
  let teacher;
  let student;
  let roomMembers;

  beforeEach(async () => {
    roomMembers = new Map();
    const sockets = new Map();
    const io = {
      on: jest.fn(),
      sockets: { adapter: { rooms: roomMembers }, sockets },
      to: () => ({ emit: jest.fn() }),
      in: (name) => ({
        disconnectSockets: () => {
          for (const id of [...(roomMembers.get(name) ?? [])]) sockets.get(id).disconnect();
        },
      }),
    };
    setupWebsocket(io, {
      rooms: { getContent: async () => ({ title: roomName, userId: 'owner' }) },
      verifyToken: token => {
        if (!token) throw new Error('missing token');
        return { userId: token };
      },
    });
    const [, connect] = io.on.mock.calls.find(([event]) => event === 'connection');

    connectSocket = (id, token) => {
      const handlers = new Map();
      const socket = {
        id,
        connected: true,
        handshake: { auth: { token } },
        rooms: new Set(),
        on: (event, handler) => handlers.set(event, handler),
        emit: jest.fn(),
        join: (name) => {
          if (!roomMembers.has(name)) roomMembers.set(name, new Set());
          roomMembers.get(name).add(id);
          socket.rooms.add(name);
        },
        to: () => ({ emit: jest.fn() }),
        receive: (event, ...args) => handlers.get(event)(...args),
        disconnect: () => {
          socket.receive('disconnecting');
          for (const name of socket.rooms) {
            const members = roomMembers.get(name);
            members.delete(id);
            if (!members.size) roomMembers.delete(name);
          }
          socket.rooms.clear();
          socket.connected = false;
          sockets.delete(id);
          socket.receive('disconnect');
        },
      };
      sockets.set(id, socket);
      connect(socket);
      return socket;
    };

    teacher = connectSocket('teacher', 'owner');
    await teacher.receive('create-room', request);
    expect(teacher.emit).toHaveBeenCalledWith('create-success', roomName);
    teacher.receive('launch-teacher-mode', { roomName, questions, launchId: 'launch', quizTitle: 'Quiz' });
    teacher.receive('next-question', { roomName, question: questions[1] });
    student = connectSocket('student');
    student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });
    expect(student.emit).toHaveBeenCalledWith('join-success', roomName);
    teacher.disconnect();
  });

  test('restores the current question and answers submitted while the teacher was away', async () => {
    const acknowledge = jest.fn();
    student.receive('submit-answer', { roomName, answer: [true], idQuestion: 2 }, acknowledge);
    expect(acknowledge).toHaveBeenCalledWith(true);

    const returningTeacher = connectSocket('returning-teacher', 'owner');
    await returningTeacher.receive('create-room', { ...request, resumeOnly: true });
    expect(returningTeacher.emit).toHaveBeenCalledWith('create-success', roomName, {
      mode: 'teacher', questions, quizTitle: 'Quiz', launchId: 'launch', currentQuestion: questions[1],
      students: [{ id: 'student', name: 'Student', room: roomName, isConnected: true,
        answers: [{ answer: [true], idQuestion: 2 }] }],
    });
    expect(roomMembers.get(roomName)).toEqual(new Set(['student', 'returning-teacher']));
  });

  test('rejects another account and keeps the quiz open until the owner ends it', async () => {
    const other = connectSocket('other-teacher', 'other');
    await other.receive('create-room', request);
    expect(other.emit).toHaveBeenCalledWith('create-failure', expect.any(String));
    other.receive('end-quiz', { roomName });
    expect(student.connected).toBe(true);
    student.disconnect();
    expect(roomMembers.has(roomName)).toBe(false);

    const returningTeacher = connectSocket('returning-teacher', 'owner');
    await returningTeacher.receive('create-room', request);
    expect(returningTeacher.emit).toHaveBeenCalledWith('create-success', roomName, expect.objectContaining({
      currentQuestion: questions[1], students: [expect.objectContaining({ isConnected: false })],
    }));
    returningTeacher.receive('end-quiz', { roomName });

    const newTeacherSocket = connectSocket('new-teacher-socket', 'owner');
    await newTeacherSocket.receive('create-room', request);
    expect(newTeacherSocket.emit).toHaveBeenCalledWith('create-success', roomName);
  });
});
