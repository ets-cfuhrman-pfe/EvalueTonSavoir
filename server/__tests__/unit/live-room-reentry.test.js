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
  let ownedRooms;
  let broadcast;

  beforeEach(async () => {
    roomMembers = new Map();
    ownedRooms = [{ _id: request.roomId }];
    broadcast = jest.fn();
    const to = target => ({ emit: (...args) => broadcast(target, ...args) });
    const sockets = new Map();
    const io = {
      on: jest.fn(),
      sockets: { adapter: { rooms: roomMembers }, sockets },
      to,
      in: (name) => ({
        disconnectSockets: () => {
          for (const id of [...(roomMembers.get(name) ?? [])]) sockets.get(id).disconnect();
        },
      }),
    };
    setupWebsocket(io, {
      rooms: {
        getContent: async () => ({ _id: request.roomId, title: roomName, userId: 'owner' }),
        getUserRooms: async () => ownedRooms,
        findByTitle: async () => [{ _id: request.roomId, title: roomName, userId: 'owner' }],
      },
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
        leave: (name) => {
          const members = roomMembers.get(name);
          members?.delete(id);
          if (!members?.size) roomMembers.delete(name);
          socket.rooms.delete(name);
        },
        to,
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
    await student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });
    expect(student.emit).toHaveBeenCalledWith('join-success', roomName, { roomId: request.roomId, active: true });
    teacher.disconnect();
  });

  test('sends student roster changes only to teachers and still publishes participant counts', async () => {
    const firstTeacher = connectSocket('first-teacher', 'owner');
    const secondTeacher = connectSocket('second-teacher', 'owner');
    await firstTeacher.receive('create-room', { ...request, resumeOnly: true });
    await secondTeacher.receive('create-room', { ...request, resumeOnly: true });
    broadcast.mockClear();

    const newStudent = connectSocket('new-student');
    await newStudent.receive('join-room', { enteredRoomName: roomName, username: 'New student' });
    newStudent.disconnect();

    const teacherIds = [firstTeacher.id, secondTeacher.id];
    expect(broadcast.mock.calls).toEqual([
      [teacherIds, 'user-joined', expect.objectContaining({ id: newStudent.id })],
      ['teacher-rooms:owner', 'room-status', expect.objectContaining({ participantCount: 2 })],
      [teacherIds, 'user-disconnected', newStudent.id],
      ['teacher-rooms:owner', 'room-status', expect.objectContaining({ participantCount: 1 })],
    ]);
  });

  test('publishes participant counts without sending roster events while teachers are away', async () => {
    broadcast.mockClear();
    const newStudent = connectSocket('new-student');
    await newStudent.receive('join-room', { enteredRoomName: roomName, username: 'New student' });
    newStudent.disconnect();

    expect(broadcast.mock.calls).toEqual([
      ['teacher-rooms:owner', 'room-status', expect.objectContaining({ participantCount: 2 })],
      ['teacher-rooms:owner', 'room-status', expect.objectContaining({ participantCount: 1 })],
    ]);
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
    expect(roomMembers.get(`quiz-room:${request.roomId}`)).toEqual(new Set(['student', 'returning-teacher']));
  });

  test.each([request.quizId, 'other-quiz'])('refuses to launch %s in a room with an active quiz', async (quizId) => {
    const owner = connectSocket('launching-teacher', 'owner');
    await owner.receive('create-room', { ...request, quizId, resumeOnly: false });

    expect(owner.emit).toHaveBeenCalledWith('create-failure', expect.any(String), 'room-busy');
    expect(owner.emit).not.toHaveBeenCalledWith('create-success', expect.anything(), expect.anything());
    expect(student.connected).toBe(true);
  });

  test('replaces the confirmed quiz and retains the roster when another owned room is unopened', async () => {
    ownedRooms.push({ _id: 'unopened-room' });
    student.receive('submit-answer', { roomName, answer: [true], idQuestion: 2 });
    const owner = connectSocket('replacing-teacher', 'owner');
    await owner.receive('create-room', {
      ...request, quizId: 'replacement-quiz', resumeOnly: false,
      replacement: { expectedLaunchId: 'launch', launchId: 'next-launch', mode: 'teacher', questions, quizTitle: 'Next quiz' },
    });
    expect(owner.emit).toHaveBeenCalledWith('create-success', roomName, expect.objectContaining({
      launchId: 'next-launch', currentQuestion: questions[0],
      students: [expect.objectContaining({ id: 'student', isConnected: true, answers: [] })],
    }));
  });

  test('keeps the active quiz when the confirmed launch ID is stale', async () => {
    const owner = connectSocket('replacing-teacher', 'owner');
    await owner.receive('create-room', {
      ...request, quizId: 'replacement-quiz', resumeOnly: false,
      replacement: {
        expectedLaunchId: 'old-launch',
        launchId: 'next-launch', mode: 'teacher', questions, quizTitle: 'Next quiz',
      },
    });
    expect(owner.emit).toHaveBeenCalledWith('create-failure', expect.any(String), 'room-busy');
    await owner.receive('create-room', { ...request, resumeOnly: true });
    expect(owner.emit).toHaveBeenCalledWith('create-success', roomName, expect.objectContaining({ launchId: 'launch' }));
  });

  test('rejects another account and keeps the quiz open until the owner ends it', async () => {
    const other = connectSocket('other-teacher', 'other');
    await other.receive('create-room', request);
    expect(other.emit).toHaveBeenCalledWith('create-failure', expect.any(String));
    other.receive('end-quiz', { roomName });
    expect(student.connected).toBe(true);
    student.disconnect();
    expect(roomMembers.has(`quiz-room:${request.roomId}`)).toBe(false);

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
