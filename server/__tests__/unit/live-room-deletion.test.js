const { setupWebsocket } = require('../../socket/socket');
const RoomsController = require('../../controllers/room');

jest.mock('../../config/logger');

describe('live room deletion coordination', () => {
  const roomName = 'DELETEME';
  const roomId = 'room-to-delete';
  const quizId = 'quiz-id';
  const questions = [{ question: { id: '1' } }];
  let connectSocket;
  let liveRooms;
  let roomMembers;
  let getContent;

  beforeEach(() => {
    roomMembers = new Map();
    getContent = jest.fn(async () => ({ _id: roomId, title: roomName, userId: 'owner' }));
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
    liveRooms = setupWebsocket(io, {
      rooms: {
        getContent,
        getUserRooms: async () => [{ _id: roomId }],
        findByTitle: async () => [{ _id: roomId, title: roomName, userId: 'owner' }],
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
  });

  test('claimForDeletion blocks a concurrent launch while the database delete is in flight', async () => {
    const teacher = connectSocket('teacher', 'owner');
    const student = connectSocket('student');
    await student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });
    expect(student.emit).toHaveBeenCalledWith('join-success', roomName, expect.objectContaining({ active: false }));

    expect(liveRooms.claimForDeletion(roomId)).toBe(true);
    expect(liveRooms.claimForDeletion(roomId)).toBe(false);

    await teacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    expect(teacher.emit).toHaveBeenCalledWith('create-failure', expect.any(String));
    expect(liveRooms.isQuizRunning(roomId)).toBe(false);

    teacher.receive('launch-teacher-mode', {
      roomName,
      questions,
      launchId: 'launch',
      quizTitle: 'Quiz',
    });
    expect(liveRooms.isQuizRunning(roomId)).toBe(false);

    liveRooms.finalizeDeletion(roomId);
    expect(student.connected).toBe(false);
    expect(liveRooms.isQuizRunning(roomId)).toBe(false);
  });

  test('delete refuses while a quiz is running and leaves the live room intact', async () => {
    const teacher = connectSocket('teacher', 'owner');
    await teacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    teacher.receive('launch-teacher-mode', {
      roomName,
      questions,
      launchId: 'launch',
      quizTitle: 'Quiz',
    });
    expect(liveRooms.isQuizRunning(roomId)).toBe(true);

    const roomsModel = {
      getOwner: jest.fn(async () => 'owner'),
      delete: jest.fn(async () => true),
    };
    const controller = new RoomsController(roomsModel);
    controller.liveRooms = liveRooms;

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    await controller.delete({ params: { roomId }, user: { userId: 'owner' } }, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(409);
    expect(roomsModel.delete).not.toHaveBeenCalled();
    expect(liveRooms.isQuizRunning(roomId)).toBe(true);
  });

  test('controller claims before delete and finalizes only after a successful DB delete', async () => {
    const student = connectSocket('student');
    await student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });

    let releaseDelete;
    const roomsModel = {
      getOwner: jest.fn(async () => 'owner'),
      delete: jest.fn(() => new Promise(resolve => {
        releaseDelete = resolve;
      })),
    };
    const controller = new RoomsController(roomsModel);
    controller.liveRooms = liveRooms;

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const deletePromise = controller.delete(
      { params: { roomId }, user: { userId: 'owner' } },
      res,
      jest.fn()
    );

    await Promise.resolve();
    expect(roomsModel.delete).toHaveBeenCalledWith(roomId);

    const racingTeacher = connectSocket('racing-teacher', 'owner');
    await racingTeacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    expect(racingTeacher.emit).toHaveBeenCalledWith('create-failure', expect.any(String));
    expect(liveRooms.isQuizRunning(roomId)).toBe(false);

    releaseDelete(true);
    await deletePromise;

    expect(res.status).toHaveBeenCalledWith(200);
    expect(student.connected).toBe(false);
    expect(liveRooms.isQuizRunning(roomId)).toBe(false);
  });

  test('controller releases the claim when the database delete fails', async () => {
    const roomsModel = {
      getOwner: jest.fn(async () => 'owner'),
      delete: jest.fn(async () => false),
    };
    const controller = new RoomsController(roomsModel);
    controller.liveRooms = liveRooms;

    const next = jest.fn();
    await controller.delete(
      { params: { roomId }, user: { userId: 'owner' } },
      { status: jest.fn().mockReturnThis(), json: jest.fn() },
      next
    );

    expect(next).toHaveBeenCalled();

    const teacher = connectSocket('teacher', 'owner');
    await teacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    expect(teacher.emit).toHaveBeenCalledWith('create-success', roomName);
  });

  test('controller releases the claim when the database delete throws', async () => {
    const roomsModel = {
      getOwner: jest.fn(async () => 'owner'),
      delete: jest.fn(async () => { throw new Error('mongo unavailable'); }),
    };
    const controller = new RoomsController(roomsModel);
    controller.liveRooms = liveRooms;

    const next = jest.fn();
    await controller.delete(
      { params: { roomId }, user: { userId: 'owner' } },
      { status: jest.fn().mockReturnThis(), json: jest.fn() },
      next
    );

    expect(next).toHaveBeenCalledWith(expect.any(Error));

    const teacher = connectSocket('teacher', 'owner');
    await teacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    expect(teacher.emit).toHaveBeenCalledWith('create-success', roomName);
  });

  test('join-room uppercases manually typed lowercase room names', async () => {
    const findByTitle = jest.fn(async (title) => {
      expect(title).toBe('DELETEME');
      return [{ _id: roomId, title: roomName, userId: 'owner' }];
    });
    // Rebuild socket layer with a findByTitle spy.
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
    liveRooms = setupWebsocket(io, {
      rooms: {
        getContent,
        getUserRooms: async () => [{ _id: roomId }],
        findByTitle,
      },
      verifyToken: token => ({ userId: token }),
    });
    const [, connect] = io.on.mock.calls.find(([event]) => event === 'connection');
    const handlers = new Map();
    const student = {
      id: 'lower-student',
      connected: true,
      handshake: { auth: {} },
      rooms: new Set(),
      on: (event, handler) => handlers.set(event, handler),
      emit: jest.fn(),
      join: (name) => {
        if (!roomMembers.has(name)) roomMembers.set(name, new Set());
        roomMembers.get(name).add('lower-student');
        student.rooms.add(name);
      },
      leave: jest.fn(),
      to: () => ({ emit: jest.fn() }),
      receive: (event, ...args) => handlers.get(event)(...args),
      disconnect: jest.fn(),
    };
    sockets.set('lower-student', student);
    connect(student);

    await student.receive('join-room', { enteredRoomName: 'deleteme', username: 'Student' });

    expect(findByTitle).toHaveBeenCalledWith('DELETEME');
    expect(student.emit).toHaveBeenCalledWith(
      'join-success',
      'DELETEME',
      expect.objectContaining({ roomId, active: false })
    );
  });

  test('rename updates the live room title used by waiting students', async () => {
    const student = connectSocket('student');
    await student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });

    getContent.mockResolvedValue({ _id: roomId, title: 'RENAMED ROOM', userId: 'owner' });
    liveRooms.renameRoom(roomId, 'renamed room');

    const teacher = connectSocket('teacher', 'owner');
    await teacher.receive('create-room', { roomId, quizId, resumeOnly: false });
    expect(teacher.emit).toHaveBeenCalledWith(
      'create-success',
      'RENAMED ROOM',
      null,
      [expect.objectContaining({ room: 'RENAMED ROOM' })]
    );
  });
});
