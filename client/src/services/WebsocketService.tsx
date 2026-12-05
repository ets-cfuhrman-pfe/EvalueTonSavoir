import { io, Socket } from 'socket.io-client';
import { AnswerType } from 'src/pages/Student/JoinRoom/JoinRoomV2';
import { QuestionType } from 'src/Types/QuestionType';
import type { Answer, Student } from 'src/Types/StudentType';

// Must (manually) sync these types to server/socket/socket.js

export type AnswerSubmissionToBackendType = {
    roomName: string;
    username: string;
    answer: AnswerType;
    idQuestion: number;
    launchId?: string;
};

export type AnswerReceptionFromBackendType = {
    idUser: string;
    username: string;
    answer: AnswerType;
    idQuestion: number;
};

type QuizDelivery = { launchId?: string; recipientId?: string };

function definedQuizDelivery({ launchId, recipientId }: QuizDelivery = {}): QuizDelivery {
    return {
        ...(launchId !== undefined ? { launchId } : {}),
        ...(recipientId !== undefined ? { recipientId } : {}),
    };
}

export type QuizLaunch = { questions: QuestionType[]; quizTitle: string; launchId?: string };
export type RoomStatus = {
    roomId: string;
    quizId?: string;
    quizTitle?: string;
    launchId?: string;
    participantCount: number;
};
export type QuizReplacement = QuizLaunch & {
    launchId: string;
    expectedLaunchId: string;
    mode: 'teacher' | 'student';
};
export type LiveQuizSnapshot = QuizLaunch & {
    mode: 'teacher' | 'student';
    currentQuestion: QuestionType;
    students: (Omit<Student, 'answers'> & { answers: Pick<Answer, 'answer' | 'idQuestion'>[] })[];
};

class WebSocketService {
    private socket: Socket | null = null;

    connect(backendUrl: string, token?: string | null): Socket {
        this.socket = this.openSocket(backendUrl, token);
        return this.socket;
    }

    private openSocket(backendUrl: string, token?: string | null): Socket {
        // console.log(`WebSocketService.connect('${backendUrl}')`);

        // // Ensure the URL uses wss: if the URL starts with https:
        // const protocol = backendUrl.startsWith('https:') ? 'wss:' : 'ws:';
        // console.log(`WebSocketService.connect: protocol=${protocol}`);
        // const url = backendUrl.replace(/^http(s):/, protocol);
        // console.log(`WebSocketService.connect: changed url=${url}`);
        const url = backendUrl || window.location.host;

        return io(url, {
            transports: ['websocket'],
            reconnectionAttempts: 1,
            ...(token ? { auth: { token } } : {}),
        });

    }

    watchRooms(backendUrl: string, token: string, onSnapshot: (rooms: RoomStatus[]) => void, onUpdate: (room: RoomStatus) => void) {
        const socket = this.openSocket(backendUrl, token);
        socket.on('connect', () => socket.emit('watch-rooms'));
        socket.on('room-statuses', onSnapshot);
        socket.on('room-status', onUpdate);
        return () => { socket.disconnect(); };
    }

    disconnect() {
        if (this.socket) {
            this.socket.disconnect();
            this.socket = null;
        }
    }

    createRoom(room: string | { roomId: string; quizId: string; resumeOnly: boolean; replacement?: QuizReplacement }) {
        if (this.socket) {
            this.socket.emit('create-room', room);
        }
    }

    // deleteRoom(roomName: string) {
    //     console.log('WebsocketService: deleteRoom', roomName);
    //     if (this.socket) {
    //         console.log('WebsocketService: emit: delete-room', roomName);
    //         this.socket.emit('delete-room', roomName);
    //     }
    // }

    nextQuestion(args: {roomName: string, questions: QuestionType[] | undefined, questionIndex: number, isLaunch: boolean, quizTitle?: string} & QuizDelivery) {
        // deconstruct args
        const { roomName, questions, questionIndex, isLaunch, quizTitle } = args;
        console.log('WebsocketService: nextQuestion', roomName, questions, questionIndex, isLaunch);
        if (!questions || !questions[questionIndex]) {
            throw new Error('WebsocketService: nextQuestion: question is null');
        }
        
        if (this.socket) {
            const delivery = definedQuizDelivery(args);
            if (isLaunch) {
                this.socket.emit('launch-teacher-mode', { roomName, questions, quizTitle, ...delivery });
            }
            const question = questions[questionIndex];
            this.socket.emit('next-question', { roomName, question, ...delivery });
        }
    }

    launchStudentModeQuiz(roomName: string, questions: unknown, quizTitle?: string, delivery?: QuizDelivery) {
        console.log('WebsocketService: launchStudentModeQuiz', roomName, questions, this.socket);
        if (this.socket) {
            this.socket.emit('launch-student-mode', { roomName, questions, quizTitle, ...definedQuizDelivery(delivery) });
        }
    }

    endQuiz(roomName: string, onEnded: (ended: boolean) => void, launchId?: string) {
        if (!this.socket?.connected) {
            onEnded(false);
            return;
        }
        this.socket.timeout(5000).emit('end-quiz', { roomName, launchId }, (error: Error | null, ended: boolean) => {
            onEnded(!error && ended);
        });
    }

    joinRoom(enteredRoomName: string, username: string, roomId?: string) {
        if (this.socket) {
            this.socket.emit('join-room', {
                enteredRoomName: typeof enteredRoomName === 'string' ? enteredRoomName.trim().toUpperCase() : '',
                username,
                roomId,
            });
        }
    }

    submitAnswer(answerData: AnswerSubmissionToBackendType, onAccepted: (accepted: boolean) => void) {
        if (!this.socket) {
            onAccepted(false);
            return;
        }
        this.socket.timeout(5000).emit('submit-answer', answerData, (error: Error | null, accepted: boolean) => {
            onAccepted(!error && accepted);
        });
    }
}

const webSocketService = new WebSocketService();
export default webSocketService;
