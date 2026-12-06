//WebsocketService.test.tsx
import { BaseQuestion, parse } from 'gift-pegjs';
import WebsocketService from '../../services/WebsocketService';
import { io, Socket } from 'socket.io-client';
import { ENV_VARIABLES } from 'src/constants';
import { QuestionType } from 'src/Types/QuestionType';

jest.mock('socket.io-client');

describe('WebSocketService', () => {
    let mockSocket: Partial<Socket>;

    beforeEach(() => {
        mockSocket = {
            emit: jest.fn(),
            disconnect: jest.fn(),
            connect: jest.fn(),
            connected: true,
            timeout: jest.fn().mockReturnThis(),
        };

        (io as jest.Mock).mockReturnValue(mockSocket);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('connect should initialize socket connection', () => {
        WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        expect(io).toHaveBeenCalled();
        expect(WebsocketService['socket']).toBe(mockSocket);
    });

    test('disconnect should terminate socket connection', () => {
        mockSocket = WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        expect(WebsocketService['socket']).toBeTruthy();
        WebsocketService.disconnect();
        expect(mockSocket.disconnect).toHaveBeenCalled();
        expect(WebsocketService['socket']).toBeNull();
    });

    test('createRoom should emit create-room event', () => {
        const roomName = 'Test Room';
        WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        WebsocketService.createRoom(roomName);
        expect(mockSocket.emit).toHaveBeenCalledWith('create-room', roomName);
    });

    test('nextQuestion should emit next-question event with correct parameters', () => {
        const roomName = 'testRoom';
        const mockGiftQuestions = parse('A {T}');
        const mockQuestions: QuestionType[] = mockGiftQuestions.map((question, index) => {
            if (question.type !== "Category")
                question.id = (index + 1).toString();
            const newMockQuestion = question;
            return {question : newMockQuestion as BaseQuestion};
        });
        mockSocket = WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        WebsocketService.nextQuestion({roomName, questions: mockQuestions, questionIndex: 0, isLaunch: false});
        const question = mockQuestions[0];
        expect((mockSocket.emit as jest.Mock).mock.calls).toStrictEqual([
            ['next-question', { roomName, question }],
        ]);
    });

    test.each([
        [{ launchId: 'launch-1', recipientId: undefined }, { launchId: 'launch-1' }],
        [{ launchId: undefined, recipientId: 'student-1' }, { recipientId: 'student-1' }],
        [{ launchId: 'launch-1', recipientId: 'student-1' }, { launchId: 'launch-1', recipientId: 'student-1' }],
    ])('quiz delivery emits only the defined metadata in %p', (delivery, expectedDelivery) => {
        const roomName = 'testRoom';
        const question = { question: parse('A {T}')[0] as BaseQuestion };
        const questions = [question];
        const quizTitle = 'Test Quiz';

        WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        WebsocketService.nextQuestion({ roomName, questions, questionIndex: 0, isLaunch: true, quizTitle, ...delivery });
        WebsocketService.launchStudentModeQuiz(roomName, questions, quizTitle, delivery);

        expect((mockSocket.emit as jest.Mock).mock.calls).toStrictEqual([
            ['launch-teacher-mode', { roomName, questions, quizTitle, ...expectedDelivery }],
            ['next-question', { roomName, question, ...expectedDelivery }],
            ['launch-student-mode', { roomName, questions, quizTitle, ...expectedDelivery }],
        ]);
    });

    test('launchStudentModeQuiz should emit launch-student-mode event with correct parameters', () => {
        const roomName = 'testRoom';
        const questions = [{ id: 1, text: 'Sample Question' }];
        const quizTitle = 'Test Quiz';

        mockSocket = WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        WebsocketService.launchStudentModeQuiz(roomName, questions, quizTitle);
        expect(mockSocket.emit).toHaveBeenCalledWith('launch-student-mode', {
            roomName,
            questions,
            quizTitle
        });
    });

    test('endQuiz should emit end-quiz event with correct parameters', () => {
        const roomName = 'testRoom';

        mockSocket = WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        const onEnded = jest.fn();
        WebsocketService.endQuiz(roomName, onEnded);
        expect(mockSocket.emit).toHaveBeenCalledWith('end-quiz', { roomName }, expect.any(Function));
        const [, , acknowledge] = (mockSocket.emit as jest.Mock).mock.calls[0];
        acknowledge(null, true);
        expect(onEnded).toHaveBeenCalledWith(true);
    });

    test('joinRoom should emit join-room event with uppercase room names', () => {
        const enteredRoomName = 'testRoom';
        const username = 'testUser';

        mockSocket = WebsocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);
        WebsocketService.joinRoom(enteredRoomName, username);
        expect(mockSocket.emit).toHaveBeenCalledWith('join-room', {
            enteredRoomName: 'TESTROOM',
            username,
            roomId: undefined,
        });
    });
});
