import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Socket } from 'socket.io-client';
import { BaseQuestion, parse, Question } from 'gift-pegjs';
import { v4 as uuidv4 } from 'uuid';
import LiveResultsComponent from 'src/components/LiveResults/LiveResultsV2';
import webSocketService, {
    AnswerReceptionFromBackendType,
    LiveQuizSnapshot,
    QuizReplacement,
    RoomStatus,
} from '../../../services/WebsocketService';
import { QuizType } from '../../../Types/QuizType';
import { ENV_VARIABLES, MAX_PARTICIPANTS } from 'src/constants';
import { Student, Answer } from '../../../Types/StudentType';
import LoadingCircle from 'src/components/LoadingCircle/LoadingCircle';

import QuestionDisplayV2 from 'src/components/QuestionsDisplay/QuestionDisplayV2';
import ApiService from '../../../services/ApiService';
import { QuestionType } from 'src/Types/QuestionType';
import { checkIfIsCorrect } from './useRooms';
import { RoomType } from '../../../Types/RoomType';
import {
    Button,
    Alert,
    Card,
    CardContent,
    CardActionArea,
    Collapse,
    Typography,
    Box,
    Chip,
} from '@mui/material';
import {
    ArrowBack,
    QrCode,
    ChevronLeft,
    ChevronRight,
    Stop,
    PeopleAlt,
    CheckBox,
    CheckBoxOutlineBlank,
    ExpandMore,
    ExpandLess,
} from '@mui/icons-material';
import QRCodeModal from '../../../components/QRCodeModal';
import ConfirmDialog from '../../../components/ConfirmDialog/ConfirmDialog';

const isStudentConnected = (student: Student) => student.isConnected !== false;

const ManageRoomV2: React.FC = () => {
    const navigate = useNavigate();
    const { quizId = '' } = useParams<{ quizId: string }>();
    const [searchParams] = useSearchParams();
    const roomToResume = searchParams.get('resumeRoom');
    const resumeRequested = useRef(false);
    const [socket, setSocket] = useState<Socket | null>(null);
    const [students, setStudents] = useState<Student[]>([]);
    const [quizQuestions, setQuizQuestions] = useState<QuestionType[] | undefined>();
    const [quiz, setQuiz] = useState<QuizType | null>(null);
    const [liveQuizTitle, setLiveQuizTitle] = useState('');
    const [quizMode, setQuizMode] = useState<'teacher' | 'student'>('teacher');
    const [connectingError, setConnectingError] = useState<string>('');
    const [currentQuestion, setCurrentQuestion] = useState<QuestionType | undefined>(undefined);
    const [quizStarted, setQuizStarted] = useState<boolean>(false);
    const [roomReady, setRoomReady] = useState(false);
    const [formattedRoomName, setFormattedRoomName] = useState('');
    const launchId = useRef<string>();
    const liveQuestions = useRef<QuestionType[]>([]);
    const [showQrModal, setShowQrModal] = useState(false);
    const [showFinishConfirm, setShowFinishConfirm] = useState(false);
    const [copied, setCopied] = useState(false);
    const [previewRoomName, setPreviewRoomName] = useState('');

    // Room selection states
    const [rooms, setRooms] = useState<RoomType[]>([]);
    const [selectedRoomId, setSelectedRoomId] = useState<string>('');
    const [roomStatuses, setRoomStatuses] = useState<Record<string, RoomStatus>>({});
    const [roomStatusReady, setRoomStatusReady] = useState(false);
    const [launchError, setLaunchError] = useState('');
    const [replacementTarget, setReplacementTarget] = useState<{ room: RoomType; launchId: string; quizTitle?: string }>();
    const idleRoom = rooms.find(room => !roomStatuses[room._id]?.quizId);
    const selectedRoomBusy = Boolean(roomStatuses[selectedRoomId]?.quizId);
    const launchRoomId = (selectedRoomBusy && idleRoom ? idleRoom._id : selectedRoomId);

    const [showQuestions, setShowQuestions] = useState(true);
    const [showResults, setShowResults] = useState(false);
    const [showCorrectAnswers, setShowCorrectAnswers] = useState(false);
    const [showStatistics, setShowStatistics] = useState(false);

    const joinRoomName = (previewRoomName || formattedRoomName).trim().toUpperCase();
    const roomParams = new URLSearchParams();
    if (joinRoomName) roomParams.set('roomName', joinRoomName);
    if (selectedRoomId) roomParams.set('roomId', selectedRoomId);
    const roomUrl = `${window.location.origin}/student/join-room?${roomParams}`;

    const handleCopy = () => {
        navigator.clipboard.writeText(roomUrl).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        });
    };

    useEffect(() => {
        const verifyLogin = async () => {
            if (!ApiService.isLoggedIn()) {
                navigate('/teacher/login');
            }
        };

        verifyLogin();
    }, []);

    // Hide header when component mounts, show when unmounts
    useEffect(() => {
        // Find and hide potential header elements
        const possibleHeaders = document.querySelectorAll('header, .header, .app-header, .main-header, .navbar, nav, .top-header, .site-header');
        
        possibleHeaders.forEach((header) => {
            (header as HTMLElement).style.display = 'none';
        });
        
        document.body.classList.add('hide-header');
        
        return () => {
            // Restore headers when leaving
            possibleHeaders.forEach((header) => {
                (header as HTMLElement).style.display = '';
            });
            document.body.classList.remove('hide-header');
        };
    }, []);

    useEffect(() => {
        if (roomToResume) return;
        if (quizId) {
            const fetchQuiz = async () => {
                const quiz = await ApiService.getQuiz(quizId);

                if (!quiz || typeof quiz === 'string') {
                    alert(
                        `Une erreur est survenue.\n Le quiz ${quizId} n'a pas été trouvé\nVeuillez réessayer plus tard`
                    );
                    console.error('Quiz not found for id:', quizId);
                    navigate('/teacher/dashboard');
                    return;
                }

                setQuiz(quiz as QuizType);
            };

            fetchQuiz();
        } else {
            alert(
                `Une erreur est survenue.\n Le quiz n'a pas été spécifié\nVeuillez réessayer plus tard`
            );
            console.error('Quiz ID not provided');
            navigate('/teacher/dashboard');
        }
    }, [quizId, roomToResume]);

    // Fetch rooms when component mounts and auto-launch
    useEffect(() => {
        const fetchRooms = async () => {
            try {
                const userRooms = await ApiService.getUserRooms();
                if (Array.isArray(userRooms)) {
                    setRooms(userRooms);
                    if (roomToResume && !userRooms.some(room => room._id === roomToResume)) {
                        setConnectingError('Salle non trouvée.');
                    }

                    // Set default to latest used room
                    const latestRoomId = localStorage.getItem('selectedRoomId');

                    if (latestRoomId && userRooms.some((room) => room._id === latestRoomId)) {
                        setSelectedRoomId(latestRoomId);
                    } else if (userRooms.length > 0) {
                        setSelectedRoomId(userRooms[userRooms.length - 1]._id);
                    }

                    // Don't auto-launch here, let the separate useEffect handle it
                } else {
                    console.error('Error fetching rooms:', userRooms);
                    setRooms([]);
                    if (roomToResume) setConnectingError('Impossible de charger la salle.');
                }
            } catch (error) {
                console.error('Error fetching user rooms:', error);
                if (roomToResume) setConnectingError('Impossible de charger la salle.');
            }
        };

        fetchRooms();
    }, [roomToResume]);

    useEffect(() => {
        if (roomToResume || formattedRoomName) return;
        const token = ApiService.getToken();
        if (!token) {
            setRoomStatusReady(true);
            return;
        }
        return webSocketService.watchRooms(ENV_VARIABLES.VITE_BACKEND_URL, token, rooms => {
            setRoomStatuses(Object.fromEntries(rooms.map(room => [room.roomId, room])));
            setRoomStatusReady(true);
        }, room => {
            setRoomStatuses(previous => ({ ...previous, [room.roomId]: room }));
        });
    }, [roomToResume, formattedRoomName]);

    const createWebSocketRoom = (room: RoomType, resumeOnly = false, replacement?: QuizReplacement) => {
        const socket = webSocketService.connect(ENV_VARIABLES.VITE_BACKEND_URL, ApiService.getToken());
        setFormattedRoomName(room.title.toUpperCase());
        let opened = resumeOnly;

        socket.on('connect', () => {
            webSocketService.createRoom({ roomId: room._id, quizId, resumeOnly: opened,
                ...(!opened && replacement ? { replacement } : {}),
            });
        });

        socket.on('create-success', (_roomName: string, snapshot?: LiveQuizSnapshot | null, waitingStudents: Student[] = []) => {
            opened = true;
            if (snapshot) {
                launchId.current = snapshot.launchId;
                liveQuestions.current = snapshot.questions;
                setLiveQuizTitle(snapshot.quizTitle);
                setQuizMode(snapshot.mode);
                setQuizQuestions(snapshot.questions);
                setCurrentQuestion(snapshot.currentQuestion);
                setStudents(snapshot.students.map(student => ({
                    ...student,
                    answers: student.answers.map(({ answer, idQuestion }) => new Answer(
                        answer, checkIfIsCorrect(answer, idQuestion, snapshot.questions), idQuestion
                    )),
                })));
            } else if (waitingStudents.length) {
                setStudents(waitingStudents);
            }
            setQuizStarted(Boolean(snapshot));
            setConnectingError('');
            setRoomReady(true);
        });
        socket.on('disconnect', () => setRoomReady(false));
        socket.on('teacher-quiz-ended', () => navigate('/teacher/dashboard'));

        socket.on('connect_error', (error) => {
            setConnectingError('Erreur lors de la connexion... Veuillez réessayer');
            console.error('ManageRoomV2: WebSocket connection error:', error);
        });

        socket.on('user-joined', (student: Student) => {
            // Mark new student as connected
            const newStudent = { ...student, isConnected: true };
            setStudents((prev) => [...prev, newStudent]);
        });

        socket.on('create-failure', (message: string, reason?: string) => {
            if (!opened && reason === 'room-busy') {
                setLaunchError(message);
                setFormattedRoomName('');
                setSocket(null);
                return;
            }
            setConnectingError(message);
            setSocket(null);
        });

        socket.on('join-failure', (message) => {
            setConnectingError(message);
            setSocket(null);
        });

        socket.on('user-disconnected', (userId: string) => {
            // Mark student as disconnected instead of removing them
            setStudents((prevUsers) => 
                prevUsers.map((user) => 
                    user.id === userId 
                        ? { ...user, isConnected: false }
                        : user
                )
            );
        });

        socket.on('submit-answer-room', ({ answer, idQuestion, idUser }: AnswerReceptionFromBackendType) => {
            const questions = liveQuestions.current;
            if (!questions.length) return;
            const submittedAnswer = new Answer(answer, checkIfIsCorrect(answer, idQuestion, questions), idQuestion);
            setStudents(previous => previous.map(student => {
                if (student.id !== idUser) return student;
                const answers = student.answers.filter(entry => entry.idQuestion !== idQuestion);
                return { ...student, answers: [...answers, submittedAnswer] };
            }));
        });

        setSocket(socket);
    };

    useEffect(() => () => { socket?.disconnect(); }, [socket]);

    useEffect(() => {
        if (!roomToResume || resumeRequested.current) return;
        const room = rooms.find(candidate => candidate._id === roomToResume);
        if (!room) return;
        resumeRequested.current = true;
        setSelectedRoomId(room._id);
        createWebSocketRoom(room, true);
    }, [roomToResume, rooms]);

    useEffect(() => {
        if (roomReady && !quizStarted) launchQuiz();
    }, [roomReady, quizStarted]);

    const nextQuestion = () => {
        if (currentQuestion) showSelectedQuestion(Number(currentQuestion.question.id));
    };

    const previousQuestion = () => {
        if (currentQuestion) showSelectedQuestion(Number(currentQuestion.question.id) - 2);
    };

    const parseQuizQuestions = () => {
        const quizQuestionArray = quiz?.content;
        if (!quizQuestionArray) return null;
        const parsedQuestions = [] as QuestionType[];

        quizQuestionArray.forEach((question, index) => {
            parsedQuestions.push({ question: parse(question)[0] as BaseQuestion });
            parsedQuestions[index].question.id = (index + 1).toString();
        });
        if (parsedQuestions.length === 0) return null;

        return parsedQuestions;
    };

    const initializeQuizQuestion = () => {
        const questions = parseQuizQuestions();
        if (questions) {
            liveQuestions.current = questions;
            setQuizQuestions(questions);
        }
        return questions;
    };

    const launchTeacherMode = () => {
        const quizQuestions = initializeQuizQuestion();
        // console.log('launchTeacherMode - quizQuestions:', quizQuestions);

        if (!quizQuestions) {
            console.log('Error launching quiz (launchTeacherMode). No questions found.');
            return;
        }

        setShowCorrectAnswers(false);
        setCurrentQuestion(quizQuestions[0]);
        webSocketService.nextQuestion({
            roomName: formattedRoomName,
            questions: quizQuestions,
            questionIndex: 0,
            isLaunch: true,
            quizTitle: quiz?.title,
            launchId: launchId.current,
        });
    };

    const launchStudentMode = () => {
        const quizQuestions = initializeQuizQuestion();
        // console.log('launchStudentMode - quizQuestions:', quizQuestions);

        if (!quizQuestions) {
            console.log('Error launching quiz (launchStudentMode). No questions found.');
            return;
        }
        setQuizQuestions(quizQuestions);
        // Set the first question as current question so it displays in student mode
        setShowCorrectAnswers(false);
        setCurrentQuestion(quizQuestions[0]);
        webSocketService.launchStudentModeQuiz(formattedRoomName, quizQuestions, quiz?.title, { launchId: launchId.current });
    };

    const launchQuiz = () => {
        setQuizStarted(true);
        if (!socket || !formattedRoomName || !quiz?.content || quiz?.content.length === 0) {
            console.log(
                `Error launching quiz. socket: ${socket}, roomName: ${formattedRoomName}, quiz: ${quiz}`
            );
            return;
        }
        launchId.current = uuidv4();
        // console.log(`Launching quiz in ${quizMode} mode...`);
        switch (quizMode) {
            case 'student':
                return launchStudentMode();
            case 'teacher':
                return launchTeacherMode();
        }
    };

    const showSelectedQuestion = (questionIndex: number) => {
        if (roomReady && quizQuestions?.[questionIndex]) {
            // Reset show answers state BEFORE changing question
            setShowCorrectAnswers(false);
            setCurrentQuestion(quizQuestions[questionIndex]);
            webSocketService.nextQuestion({
                roomName: formattedRoomName,
                questions: quizQuestions,
                questionIndex,
                isLaunch: false,
                launchId: launchId.current,
            });
        }
    };

    const finishQuiz = () => {
        setShowFinishConfirm(true);
    };

    const handleFinishConfirm = () => {
        setShowFinishConfirm(false);
        webSocketService.endQuiz(formattedRoomName, (ended) => {
            if (ended) {
                navigate('/teacher/dashboard');
            } else {
                alert('Impossible de confirmer la fin du quiz. Veuillez réessayer.');
            }
        }, launchId.current);
    };

    const handleFinishCancel = () => {
        setShowFinishConfirm(false);
    };

    const handleReturn = () => {
        navigate('/teacher/dashboard');
    };

    const handleLaunchQuiz = () => {
        if (!launchRoomId) {
            alert('Veuillez sélectionner une salle');
            return;
        }

        const selectedRoom = rooms.find((room) => room._id === launchRoomId);
        if (!selectedRoom) {
            alert('Salle non trouvée');
            return;
        }

        const active = roomStatuses[selectedRoom._id];
        if (active?.quizId) {
            if (active.launchId) setReplacementTarget({ room: selectedRoom, launchId: active.launchId, quizTitle: active.quizTitle });
            else setLaunchError('Impossible de confirmer le remplacement de ce quiz.');
            return;
        }

        localStorage.setItem('selectedRoomId', launchRoomId);
        setSelectedRoomId(launchRoomId);
        createWebSocketRoom(selectedRoom);
    };

    const confirmReplacement = () => {
        if (!replacementTarget) return;
        const { room, launchId: expectedLaunchId } = replacementTarget;
        setReplacementTarget(undefined);
        if (idleRoom || roomStatuses[room._id]?.launchId !== expectedLaunchId) {
            setLaunchError('L’état des salles a changé. Vérifiez les salles disponibles avant de relancer le quiz.');
            return;
        }
        try {
            const questions = parseQuizQuestions();
            if (!questions) throw new Error('Quiz has no questions');
            localStorage.setItem('selectedRoomId', room._id);
            createWebSocketRoom(room, false, { expectedLaunchId, launchId: uuidv4(), mode: quizMode, questions, quizTitle: quiz?.title ?? '' });
        } catch {
            setLaunchError('Impossible de lancer ce questionnaire.');
        }
    };

    if ((!quiz && !roomToResume) || (roomToResume && !formattedRoomName && !connectingError)) {
        return (
            <div className="d-flex justify-content-center align-items-center vh-100">
                <LoadingCircle text="Chargement du quiz..." />
            </div>
        );
    }

    // Initial quiz launch screen with all options
    if (!formattedRoomName && !connectingError && quiz) {
        return (
            <div className="content-container manage-room-v2">
                <div className="container-fluid p-0">
                    {/* Top Header */}
                    <div className="bg-white border-bottom shadow-sm">
                        <div className="container-fluid px-4 py-3">
                            <div className="d-flex justify-content-between align-items-center px-4">
                                <div className="d-flex flex-column align-items-start">
                                    <h1 className="h3 mb-3 text-dark fw-bold">
                                        Options de lancement du quiz
                                    </h1>
                                    <button
                                        className="btn btn-outline-secondary"
                                        onClick={handleReturn}
                                    >
                                        <ArrowBack className="me-2" style={{ fontSize: '1rem' }} />
                                        Retour au tableau de bord
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Main Content */}
                    <div className="container-fluid px-4 py-4">
                        <div className="row justify-content-center">
                            <div className="col-lg-8 col-md-10">
                                {/* Quiz Info Card */}
                                <div className="card shadow-sm mb-4">
                                    <div className="card-body text-center py-4">
                                        <h2 className="card-title h2 mb-2">{quiz.title}</h2>
                                        <p className="text-muted h4 mb-0">
                                            {quiz.content ? quiz.content.length : 0} question(s)
                                        </p>
                                    </div>
                                </div>

                                {/* Launch Button */}
                                <div className="d-grid">
                                    <button
                                        className="btn btn-primary w-100 d-flex align-items-center justify-content-center fs-4 mb-4"
                                        onClick={handleLaunchQuiz}
                                        disabled={!launchRoomId || !roomStatusReady}
                                    >
                                        Lancer le quiz
                                    </button>
                                </div>
                                {/* Room Selection Card */}
                                <div className="card shadow-sm mb-4">
                                    <div className="card-header bg-light">
                                        <h5 className="card-title mb-0">
                                            1. Sélectionner une salle
                                        </h5>
                                    </div>
                                    <div className="card-body">
                                        <div className="mb-3">
                                            <label htmlFor="roomSelect" className="form-label">
                                                Choisir une salle existante:
                                            </label>
                                            <select
                                                id="roomSelect"
                                                className="form-select"
                                                value={launchRoomId}
                                                onChange={(e) => {
                                                    setSelectedRoomId(e.target.value);
                                                    setLaunchError('');
                                                }}
                                            >
                                                <option value="">
                                                    -- Sélectionner une salle --
                                                </option>
                                                {rooms.length === 0 ? (
                                                    <option disabled>
                                                        Aucune salle disponible
                                                    </option>
                                                ) : (
                                                    rooms.map((room) => (
                                                        <option key={room._id} value={room._id} disabled={Boolean(idleRoom && roomStatuses[room._id]?.quizId)}>
                                                            {room.title}{roomStatuses[room._id]?.quizId ? ' (quiz en cours)' : ''}
                                                        </option>
                                                    ))
                                                )}
                                            </select>
                                            {(launchError || selectedRoomBusy) && (
                                                <p className="text-muted mt-2 mb-0" role="status">
                                                    {launchError || (idleRoom ? 'Une salle libre a été sélectionnée.' : 'Toutes les salles ont un quiz en cours.')}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Quiz Mode Selection Card */}
                                <div className="card shadow-sm mb-4">
                                    <div className="card-header bg-light">
                                        <h5 className="card-title mb-0">2. Rythme du quiz</h5>
                                    </div>
                                    <div className="card-body">
                                        <div className="form-check mb-3">
                                            <input
                                                className="form-check-input"
                                                type="radio"
                                                name="quizMode"
                                                id="teacherMode"
                                                value="teacher"
                                                checked={quizMode === 'teacher'}
                                                onChange={(e) =>
                                                    setQuizMode(
                                                        e.target.value as 'teacher' | 'student'
                                                    )
                                                }
                                            />
                                            <label
                                                className="form-check-label"
                                                htmlFor="teacherMode"
                                            >
                                                <strong>Rythme du professeur</strong>
                                                <div className="text-muted small">
                                                    Le professeur contrôle le passage d'une question
                                                    à l'autre
                                                </div>
                                            </label>
                                        </div>
                                        <div className="form-check">
                                            <input
                                                className="form-check-input"
                                                type="radio"
                                                name="quizMode"
                                                id="studentMode"
                                                value="student"
                                                checked={quizMode === 'student'}
                                                onChange={(e) =>
                                                    setQuizMode(
                                                        e.target.value as 'teacher' | 'student'
                                                    )
                                                }
                                            />
                                            <label
                                                className="form-check-label"
                                                htmlFor="studentMode"
                                            >
                                                <strong>Rythme de l'étudiant</strong>
                                                <div className="text-muted small">
                                                    Les étudiants avancent à leur propre rythme
                                                </div>
                                            </label>
                                        </div>
                                    </div>
                                </div>

                                {/* Launch Button */}
                                <div className="d-grid">
                                    <button
                                        className="btn btn-primary w-100 d-flex align-items-center justify-content-center fs-4"
                                        onClick={handleLaunchQuiz}
                                        disabled={!launchRoomId || !roomStatusReady}
                                    >
                                        Lancer le quiz
                                    </button>
                                </div>
                                {!launchRoomId && !selectedRoomBusy && !launchError && (
                                    <div className="alert alert-warning mt-3 mb-0">
                                        <small>
                                            Veuillez sélectionner une salle pour continuer.
                                        </small>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>

                <ConfirmDialog
                    open={Boolean(replacementTarget)}
                    title="Remplacer le quiz en cours ?"
                    message={`Le quiz « ${replacementTarget?.quizTitle || 'Quiz en cours'} » sera terminé dans ${replacementTarget?.room.title ?? ''}. Les réponses de cette session seront effacées, puis les élèves accéderont au nouveau quiz.`}
                    onConfirm={confirmReplacement}
                    onCancel={() => setReplacementTarget(undefined)}
                    buttonOrderType="warning"
                />

                {/* QR Code Modal */}
                <QRCodeModal
                    open={showQrModal}
                    onClose={() => {
                        setShowQrModal(false);
                        setPreviewRoomName('');
                    }}
                    roomName={previewRoomName || formattedRoomName}
                    roomUrl={roomUrl}
                    copied={copied}
                    onCopy={handleCopy}
                />
            </div>
        );
    }

    // Show connection error if there's one
    if (connectingError) {
        return (
            <div className="d-flex justify-content-center align-items-center vh-100">
                <Box textAlign="center" maxWidth={400}>
                    <Alert severity="error" sx={{ mb: 3 }}>
                        {connectingError}
                    </Alert>
                    <Button
                        variant="contained"
                        startIcon={<ArrowBack />}
                        onClick={handleReturn}
                    >
                        Retour au tableau de bord
                    </Button>
                </Box>
            </div>
        );
    }

    // Derived stats for header chips
    const connectedStudents = students.filter(isStudentConnected);
    const connectedCount = connectedStudents.length;
    const studentsWhoAnswered = currentQuestion
        ? connectedStudents.filter(student =>
              student.answers.some(answer => answer.idQuestion === Number(currentQuestion.question.id))
          ).length
        : 0;

    // Main room management interface
    return (
        <>
            <div className="content-container manage-room-v2">
                <div className="w-100 p-0 content-full-width">

                    {/*Top Header Bar*/}
                    <div className="manage-room-header">
                        {/* Left: quiz title + live stats */}
                        <Box display="flex" flexDirection="column" gap={0.75}>
                            {(liveQuizTitle || quiz?.title) && (
                                <Typography variant="h5" component="h1" fontWeight="bold" color="primary">
                                    {liveQuizTitle || quiz?.title}
                                </Typography>
                            )}
                            <Box display="flex" gap={1} flexWrap="wrap" alignItems="center">
                                <Chip
                                    icon={<PeopleAlt fontSize="small" />}
                                    label={`${connectedCount} / ${MAX_PARTICIPANTS} participants`}
                                    size="small"
                                    variant="outlined"
                                />
                                {currentQuestion && (
                                    <Chip
                                        label={`${studentsWhoAnswered} / ${connectedCount} ont répondu`}
                                        size="small"
                                        variant="outlined"
                                        color="info"
                                    />
                                )}
                                <Chip
                                    label={`Salle : ${formattedRoomName}`}
                                    size="small"
                                    sx={{ fontWeight: 'bold' }}
                                />
                            </Box>
                        </Box>

                        {/* Right: global action buttons */}
                        <Box display="flex" gap={2} alignItems="center">
                            <Button variant="outlined" startIcon={<ArrowBack />} onClick={handleReturn}>
                                Tableau de bord
                            </Button>
                            <Button
                                variant="contained"
                                startIcon={<QrCode />}
                                onClick={() => setShowQrModal(true)}
                            >
                                Lien de participation
                            </Button>
                            <Button
                                variant="contained"
                                color="error"
                                startIcon={<Stop />}
                                onClick={finishQuiz}
                                disabled={!roomReady}
                            >
                                Terminer le quiz
                            </Button>
                        </Box>
                    </div>

                    {/* Control Bar */}
                    {quizQuestions && currentQuestion && (
                        <div className="manage-room-control-bar">
                            {/* Left: display options */}
                            <Box>
                                <Button
                                    variant="outlined"
                                    size="small"
                                    onClick={() => setShowCorrectAnswers(!showCorrectAnswers)}
                                    sx={{ mr: 1 }}
                                >{showCorrectAnswers
                                            ? <CheckBox fontSize="small" color="success" sx={{ mr: 1 }} />
                                            : <CheckBoxOutlineBlank fontSize="small" sx={{ mr: 1 }} />}
                                    Réponses
                                </Button>

                                 <Button
                                    variant="outlined"
                                    size="small"
                                    onClick={() => setShowStatistics(!showStatistics)}
                                    sx={{ mr: 1 }}
                                >{showStatistics
                                            ? <CheckBox fontSize="small" color="success" sx={{ mr: 1 }} />
                                            : <CheckBoxOutlineBlank fontSize="small" sx={{ mr: 1 }} />}
                                    Progression
                                </Button>
                            </Box>

                            {/* Center: pagination */}
                            <Box display="flex" alignItems="center" gap={2} className="manage-room-pagination">
                                <Button
                                    variant="outlined"
                                    size="small"
                                    startIcon={<ChevronLeft />}
                                    onClick={previousQuestion}
                                    disabled={Number(currentQuestion.question.id) <= 1}
                                >
                                    Précédente
                                </Button>
                                <Typography variant="body1" fontWeight="bold" color="text.primary">
                                    {currentQuestion.question.id} / {quizQuestions.length}
                                </Typography>
                                <Button
                                    variant="outlined"
                                    size="small"
                                    endIcon={<ChevronRight />}
                                    onClick={nextQuestion}
                                    disabled={Number(currentQuestion.question.id) >= quizQuestions.length}
                                >
                                    Suivante
                                </Button>
                            </Box>

                            {/* Right: spacer to keep pagination truly centered */}
                            <Box sx={{ minWidth: 180 }} />
                        </div>
                    )}

                    {/* Main Content */}
                    <div className="row g-0">
                        <div className="col-12 bg-white shadow-sm">
                            <div className="p-4">
                                {quizQuestions ? (
                                    <Box display="flex" flexDirection="column" gap={3}>
                                        {/* Questions Box */}
                                        <Box width="100%">
                                            <div className="quiz-question-card">
                                                {currentQuestion && (
                                                    <Card elevation={2}>
                                                        <CardActionArea
                                                            onClick={() => setShowQuestions(!showQuestions)}
                                                            sx={{
                                                                display: 'flex',
                                                                justifyContent: 'space-between',
                                                                alignItems: 'center',
                                                                px: 2,
                                                                py: 1,
                                                                borderBottom: showQuestions ? '1px solid rgba(0,0,0,0.1)' : 'none'
                                                            }}
                                                        >
                                                            <Typography variant="subtitle1" fontWeight="bold">
                                                                Question {currentQuestion.question.id}
                                                            </Typography>
                                                            {showQuestions ? <ExpandLess /> : <ExpandMore />}
                                                        </CardActionArea>
                                                        <Collapse in={showQuestions} unmountOnExit>
                                                            <CardContent>
                                                                <QuestionDisplayV2
                                                                    key={currentQuestion.question.id}
                                                                    showAnswer={showCorrectAnswers}
                                                                    question={currentQuestion.question as Question}
                                                                    students={students}
                                                                    showStatistics={showStatistics}
                                                                    showCorrectnessBanner={false}
                                                                    sideImageLayout={true}
                                                                />
                                                            </CardContent>
                                                        </Collapse>
                                                    </Card>
                                                )}
                                            </div>
                                        </Box>

                                        {/* Results Box */}
                                        <Box width="100%">
                                            <div className="quiz-results-card">
                                                <Card elevation={2}>
                                                    <CardActionArea
                                                        onClick={() => setShowResults(!showResults)}
                                                        sx={{
                                                            display: 'flex',
                                                            justifyContent: 'space-between',
                                                            alignItems: 'center',
                                                            px: 2,
                                                            py: 1,
                                                            borderBottom: showResults ? '1px solid rgba(0,0,0,0.1)' : 'none'
                                                        }}
                                                    >
                                                        <Typography variant="subtitle1" fontWeight="bold">
                                                            Résultats
                                                        </Typography>
                                                        {showResults ? <ExpandLess /> : <ExpandMore />}
                                                    </CardActionArea>
                                                    <Collapse in={showResults} unmountOnExit>
                                                        <CardContent sx={{ p: 0 }}>
                                                            <LiveResultsComponent
                                                                questions={quizQuestions}
                                                                showSelectedQuestion={showSelectedQuestion}
                                                                students={students}                                                            
                                                                selectedQuestionIndex={currentQuestion ? Number(currentQuestion.question.id) - 1 : undefined}
                                                            />
                                                        </CardContent>
                                                    </Collapse>
                                                </Card>
                                            </div>
                                        </Box>
                                    </Box>
                                ) : (
                                    <Box textAlign="center" py={8}>
                                        <LoadingCircle text="Préparation du quiz..." />
                                    </Box>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <QRCodeModal
                open={showQrModal}
                onClose={() => setShowQrModal(false)}
                roomName={formattedRoomName}
                roomUrl={roomUrl}
                copied={copied}
                onCopy={handleCopy}
            />

            <ConfirmDialog
                open={showFinishConfirm}
                title="Terminer le quiz"
                message="Êtes-vous sûr de vouloir terminer le quiz ?"
                onConfirm={handleFinishConfirm}
                onCancel={handleFinishCancel}
                buttonOrderType="warning"
            />
        </>
    );
};

export default ManageRoomV2;
