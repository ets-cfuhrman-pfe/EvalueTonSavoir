const { setupWebsocket } = require('../../socket/socket');

jest.mock('../../config/logger');

describe('live room teacher re-entry', () => {
  const roomName = 'A4ROOM';
  let returningTeacher;

  beforeEach(() => {
    const rooms = new Map();
    const io = {
      on: jest.fn(),
      sockets: { adapter: { rooms } },
      to: jest.fn(() => ({ emit: jest.fn() })),
    };
    setupWebsocket(io);
    const [, connect] = io.on.mock.calls.find(([event]) => event === 'connection');

    const connectSocket = (id) => {
      const handlers = new Map();
      const socket = {
        id,
        on: (event, handler) => handlers.set(event, handler),
        emit: jest.fn(),
        join: (name) => {
          if (!rooms.has(name)) rooms.set(name, new Set());
          rooms.get(name).add(id);
        },
        to: () => ({ emit: jest.fn() }),
        receive: (event, payload) => handlers.get(event)(payload),
      };
      connect(socket);
      return socket;
    };

    const teacher = connectSocket('teacher');
    const student = connectSocket('student');
    teacher.receive('create-room', roomName);
    expect(teacher.emit).toHaveBeenCalledWith('create-success', roomName);
    student.receive('join-room', { enteredRoomName: roomName, username: 'Student' });
    expect(student.emit).toHaveBeenCalledWith('join-success', roomName);

    // Socket.IO removes the departing socket from its rooms before firing disconnect.
    rooms.get(roomName).delete(teacher.id);
    teacher.receive('disconnect');
    expect(rooms.get(roomName)).toEqual(new Set([student.id]));

    returningTeacher = connectSocket('returning-teacher');
    returningTeacher.receive('create-room', roomName);
  });

  test.failing('lets the teacher back into the same room with a student still present (A4)', () => {
    expect(returningTeacher.emit).toHaveBeenCalledWith('create-success', roomName);
  });
});
