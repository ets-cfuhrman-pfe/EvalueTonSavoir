import React, { useEffect, useState } from 'react';

import { Socket } from 'socket.io-client';
import { ENV_VARIABLES } from 'src/constants';
import { useBeforeUnload, useSearchParams, useNavigate } from 'react-router-dom';

import StudentModeQuizV2 from 'src/components/StudentModeQuiz/StudentModeQuizV2';
import TeacherModeQuizV2 from 'src/components/TeacherModeQuiz/TeacherModeQuizV2';
import webSocketService, { AnswerSubmissionToBackendType, QuizLaunch } from '../../../services/WebsocketService';
import DisconnectButton from 'src/components/DisconnectButton/DisconnectButton';

import '../../../styles/main.scss';
import { QuestionType } from '../../../Types/QuestionType';
import LoadingButton from '@mui/lab/LoadingButton';
import ValidatedTextField from '../../../components/ValidatedTextField/ValidatedTextField';
import LoginContainer from 'src/components/LoginContainer/LoginContainer';

import ApiService from '../../../services/ApiService';
import ValidationService from '../../../services/ValidationService';
import { setCurrentRoomName, clearCurrentRoomName } from '../../../utils/roomUtils';

export type AnswerType = Array<string | number | boolean>;

const JoinRoomV2: React.FC = () => {
    const navigate = useNavigate();
    const [roomName, setRoomName] = useState('');
    const [username, setUsername] = useState(ApiService.getUsername());
    const [socket, setSocket] = useState<Socket | null>(null);
    const [isWaitingForTeacher, setIsWaitingForTeacher] = useState(false);
    const [question, setQuestion] = useState<QuestionType>();
    const [quizMode, setQuizMode] = useState<string>();
    const [questions, setQuestions] = useState<QuestionType[]>([]);
    const [answers, setAnswers] = useState<AnswerSubmissionToBackendType[]>([]);
    const [connectionError, setConnectionError] = useState<string>('');
    const [isConnecting, setIsConnecting] = useState<boolean>(false);
    const [isQRCodeJoin, setIsQRCodeJoin] = useState(false);
    const [isRoomNameValid, setIsRoomNameValid] = useState(true);
    const [isUsernameValid, setIsUsernameValid] = useState(true);
    const [isManualRoomNameValid, setIsManualRoomNameValid] = useState(true);
    const [searchParams] = useSearchParams();
    const [quizCompleted, setQuizCompleted] = useState(false);
    const [quizTitle, setQuizTitle] = useState<string>('Quiz');
    const disconnectingRef = React.useRef(false);
    const activeLaunchId = React.useRef<string>();
    const pendingAnswers = React.useRef(new Set<number>());
    const roomLinkId = searchParams.get('roomId') || undefined;
    const participantName = React.useRef('');
    const joinedRoom = React.useRef<{ name: string; id?: string }>();

    useEffect(() => {
        // Room titles are stored uppercase; normalize QR/join-link query params the same way.
        const roomFromUrl = (searchParams.get('roomName') || '').trim().toUpperCase();
        if (roomLinkId) {
            setRoomName(roomFromUrl);
            setIsQRCodeJoin(true);
            setIsRoomNameValid(true);
        } else if (roomFromUrl) {
            // Validate the room name from URL
            const validationResult = ValidationService.validateField('room.name', roomFromUrl, { required: true });
            if (validationResult.isValid) {
                setRoomName(roomFromUrl);
                setIsQRCodeJoin(true);
                setIsRoomNameValid(true);
            } else {
                setConnectionError(`Nom de salle invalide: ${validationResult.errors[0]}`);
                setIsRoomNameValid(false);
            }
        }
    }, [searchParams, roomLinkId]);

    // Validate initial username on mount
    useEffect(() => {
        if (username) {
            const validationResult = ValidationService.validateField('user.username', username, { required: true });
            setIsUsernameValid(validationResult.isValid);
        }
    }, []);

    useEffect(() => {
        handleCreateSocket();
        return () => {
            webSocketService.disconnect();
        };
    }, []);

    // Hide header when component mounts, show when unmounts
    useEffect(() => {
        // Find and hide potential header elements
        const possibleHeaders = document.querySelectorAll('header, .header, .app-header, .main-header, .navbar, nav, .top-header, .site-header');
        
        for (const header of possibleHeaders) {
            (header as HTMLElement).style.display = 'none';
        }
        
        document.body.classList.add('hide-header');
        
        return () => {
            // Restore headers when leaving
            for (const header of possibleHeaders) {
                (header as HTMLElement).style.display = '';
            }
            document.body.classList.remove('hide-header');
        };
    }, []);

    // Prevent accidental browser refresh/close during active quiz
    useBeforeUnload(
        React.useCallback((event) => {
            if (isWaitingForTeacher || quizMode) {
                event.preventDefault();
                (event as any).returnValue = "Êtes-vous sûr de vouloir quitter? Votre progression sera perdue.";
            }
        }, [isWaitingForTeacher, quizMode])
    );

    // Block browser back button during active quiz
    useEffect(() => {
        const handlePopState = (_event: PopStateEvent) => {
            if (isWaitingForTeacher || quizMode) {
                const shouldLeave = globalThis.confirm(
                    "Êtes-vous sûr de vouloir quitter? Votre progression dans le questionnaire sera perdue."
                );
                if (shouldLeave) {
                    disconnect();
                } else {
                    // Push the state back to prevent navigation
                    globalThis.history.pushState(null, '', globalThis.location.href);
                }
            }
        };

        // Add initial state to enable popstate detection
        if (isWaitingForTeacher || quizMode) {
            globalThis.history.pushState(null, '', globalThis.location.href);
            globalThis.addEventListener('popstate', handlePopState);
        }

        return () => {
            globalThis.removeEventListener('popstate', handlePopState);
        };
    }, [isWaitingForTeacher, quizMode]);

    // Clear room name when component unmounts
    useEffect(() => {
        return () => {
            clearCurrentRoomName();
        };
    }, []);

    useEffect(() => {
        setAnswers(questions ? Array.from({ length: questions.length }, () => ({} as AnswerSubmissionToBackendType)) : []);
    }, [questions]);


    const resetQuiz = () => {
        setQuestion(undefined);
        setQuizMode('');
        setQuestions([]);
        activeLaunchId.current = undefined;
        pendingAnswers.current = new Set();
        setAnswers([]);
        setQuizCompleted(false);
    };

    const disconnect = () => {
        if (disconnectingRef.current) return;
        disconnectingRef.current = true;
        try {
            webSocketService.disconnect();
            setSocket(null);
            joinedRoom.current = undefined;
            setIsWaitingForTeacher(false);
            resetQuiz();
            clearCurrentRoomName();
            // Reset to initial login state
            setUsername(ApiService.getUsername());
            setConnectionError('');
            setIsConnecting(false);

            setRoomName('');
            setIsQRCodeJoin(false);
            navigate('/student/join-room', { replace: true });
        } catch (error) {
            console.error('JoinRoomV2: disconnect error:', error);
        }
    };

    const handleCreateSocket = () => {
        const socket = webSocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL);

        socket.on('connect', () => {
            const room = joinedRoom.current;
            if (room) webSocketService.joinRoom(room.name, participantName.current, room.id);
        });
        socket.on('join-success', (roomJoinedName: string, status?: { roomId: string; active: boolean }) => {
            joinedRoom.current = { name: roomJoinedName, id: status?.roomId };
            setRoomName(roomJoinedName);
            if (status?.active === false) resetQuiz();
            if (status?.active === false || !activeLaunchId.current) setIsWaitingForTeacher(true);
            setConnectionError('');
            setIsConnecting(false);
            // Set the room name in global storage for header display
            setCurrentRoomName(roomJoinedName);
        });
        socket.on('next-question', (question: QuestionType) => {
            setQuizMode('teacher');
            setIsWaitingForTeacher(false);
            setQuestion(question);
        });
        const startQuiz = (mode: 'teacher' | 'student', { questions, quizTitle, launchId }: QuizLaunch) => {
            if (launchId && launchId === activeLaunchId.current) return;
            activeLaunchId.current = launchId;
            pendingAnswers.current = new Set();
            setQuizCompleted(false);
            setQuizMode(mode);
            setIsWaitingForTeacher(mode === 'teacher');
            setQuestions(questions);
            setQuestion(mode === 'student' ? questions[0] : undefined);
            setQuizTitle(quizTitle);
        };
        socket.on('launch-teacher-mode', (launch: QuizLaunch) => startQuiz('teacher', launch));
        socket.on('launch-student-mode', (launch: QuizLaunch) => startQuiz('student', launch));
        socket.on('end-quiz', () => {
            resetQuiz();
            setIsWaitingForTeacher(true);
        });
        socket.on('room-deleted', () => {
            disconnect();
            setConnectionError('Cette salle a été supprimée.');
        });
        socket.on('join-failure', (message) => {
            joinedRoom.current = undefined;
            resetQuiz();
            clearCurrentRoomName();
            setIsWaitingForTeacher(false);
            setConnectionError(`Erreur de connexion : ${message}`);
            setIsConnecting(false);
        });
        socket.on('connect_error', (error) => {
            switch (error.message) {
                case 'timeout':
                    setConnectionError("JoinRoomV2: timeout: Le serveur n'est pas disponible");
                    break;
                case 'websocket error':
                    setConnectionError("JoinRoomV2: websocket error: Le serveur n'est pas disponible");
                    break;
            }
            setIsConnecting(false);
        });

        socket.on('disconnect', (reason) => {
            if (reason === "io server disconnect") {
                disconnect();
                setConnectionError("Le professeur a fermé la salle.");
            }
        });

        setSocket(socket);
    };

    const handleSocket = () => {
        disconnectingRef.current = false;
        setIsConnecting(true);
        setConnectionError('');
        if (!socket) {
            handleCreateSocket();
        }

        if (username && (roomName || roomLinkId)) {
            participantName.current = username;
            webSocketService.joinRoom(roomName, username, roomLinkId);
        }
    };

    const handleOnSubmitAnswer = (answer: AnswerType, idQuestion: number) => {
        const pending = pendingAnswers.current;
        if (pending.has(idQuestion)) return;
        pending.add(idQuestion);
        const answerData: AnswerSubmissionToBackendType = {
            roomName: roomName,
            answer: answer,
            username: username,
            idQuestion,
            launchId: activeLaunchId.current,
        };
        webSocketService.submitAnswer(answerData, (accepted) => {
            pending.delete(idQuestion);
            if (!accepted || pending !== pendingAnswers.current) return;
            setAnswers(prevAnswers => {
                const newAnswers = [...prevAnswers];
                newAnswers[idQuestion - 1] = answerData;
                return newAnswers;
            });
        });
    };

    const handleReturnKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter' &&
            username &&
            isUsernameValid &&
            ((!isQRCodeJoin && roomName && isManualRoomNameValid) ||
                (isQRCodeJoin && (roomName || roomLinkId) && isRoomNameValid))) {
            handleSocket();
        }
    };

    if (isWaitingForTeacher) {
        return (
            <div className='full-height' style={{ backgroundColor: 'var(--bs-light)' }}>
                <div className='card-header'>
                    <div className='flex-between'>
                        <div>
                            <DisconnectButton
                                onReturn={disconnect}
                                askConfirm={true}
                                message={`Êtes-vous sûr de vouloir quitter la salle ${roomName}?`} />
                        </div>

                        <div className='flex-grow-1 text-center'>
                            <h1 className='title-lg'>Salle: {roomName}</h1>
                            <p className='subtitle'>
                                En attente que le professeur lance le questionnaire...
                            </p>
                        </div>

                        <div className='spacer-120'></div>
                    </div>
                </div>
            </div>
        );
    }

    // Check if student has completed all questions
    const hasCompletedAllQuestions = questions.length > 0 &&
        answers.length === questions.length &&
        answers.every(answer => answer?.answer !== undefined && answer?.roomName !== undefined);

    switch (quizMode) {
        case 'student':
            return (
                <div className="d-flex flex-column full-height">
                    <StudentModeQuizV2
                        key={activeLaunchId.current}
                        questions={questions}
                        answers={answers}
                        submitAnswer={handleOnSubmitAnswer}
                        disconnectWebSocket={disconnect}
                        studentName={username}
                        quizCompleted={quizCompleted || hasCompletedAllQuestions}
                        quizTitle={quizTitle}
                        roomName={roomName}
                    />
                </div>
            );
        case 'teacher': {
            return (
                <div className="d-flex flex-column full-height">
                    {question ? (
                        <TeacherModeQuizV2
                            questionInfos={question}
                            answers={answers}
                            submitAnswer={handleOnSubmitAnswer}
                            disconnectWebSocket={disconnect}
                            quizCompleted={quizCompleted || hasCompletedAllQuestions}
                            questions={questions}
                            studentName={username}
                            quizTitle={quizTitle}
                            totalQuestions={questions.length}
                            roomName={roomName}
                        />
                    ) : (<div>Chargement de la question...</div>
                    )}
                </div>
            );
        }
        default:
            return (
                <div className="center-content compact-height" style={{ backgroundColor: 'var(--bs-light)' }}>
                    <LoginContainer
                        title={isQRCodeJoin ? `Rejoindre la salle ${roomName}` : 'Rejoindre une salle'}
                        error={connectionError}
                    >
                        <div className="card-form">
                            {/* Afficher champ salle SEULEMENT si pas de QR code */}
                            {!isQRCodeJoin && (
                                <div className="mb-3">
                                    <ValidatedTextField
                                        fieldPath="room.name"
                                        label="Nom de la salle"
                                        variant="outlined"
                                        initialValue={roomName}
                                        onValueChange={(value, isValid) => {
                                            setRoomName(value.toUpperCase());
                                            setIsManualRoomNameValid(isValid);
                                        }}
                                        placeholder="Nom de la salle"
                                        fullWidth={true}
                                        onKeyDown={handleReturnKey}
                                        required={true}
                                    />
                                </div>
                            )}

                            {/* Champ username toujours visible */}
                            <div className="mb-3">
                                <ValidatedTextField
                                    fieldPath="user.username"
                                    label="Nom d'utilisateur"
                                    variant="outlined"
                                    initialValue={username}
                                    onValueChange={(value, isValid) => {
                                        setUsername(value);
                                        setIsUsernameValid(isValid);
                                    }}
                                    placeholder="Nom d'utilisateur"
                                    fullWidth={true}
                                    onKeyDown={handleReturnKey}
                                    required={true}
                                />
                            </div>

                            <LoadingButton
                                loading={isConnecting}
                                onClick={handleSocket}
                                variant="contained"
                                className="btn-primary"
                                disabled={
                                    !username ||
                                    !isUsernameValid ||
                                    (!isQRCodeJoin && (!roomName || !isManualRoomNameValid)) ||
                                    (isQRCodeJoin && ((!roomName && !roomLinkId) || !isRoomNameValid))
                                }
                            >
                                {isQRCodeJoin ? 'Rejoindre avec QR Code' : 'Rejoindre'}
                            </LoadingButton>
                        </div>
                    </LoginContainer>
                </div>
            );
    }
};

export default JoinRoomV2;
