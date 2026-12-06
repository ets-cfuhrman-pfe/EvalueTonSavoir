import { useNavigate } from 'react-router-dom';
import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { parse } from 'gift-pegjs';

import Template from 'src/components/GiftTemplate/templates';
import { QuizType } from '../../../Types/QuizType';
import { FolderType } from '../../../Types/FolderType';
import { RoomType } from '../../../Types/RoomType';
import ApiService from '../../../services/ApiService';
import webSocketService, { RoomStatus } from '../../../services/WebsocketService';
import { ENV_VARIABLES } from 'src/constants';
import ImportModal from 'src/components/ImportModal/ImportModal';
import ValidatedTextField from 'src/components/ValidatedTextField/ValidatedTextField';

import DownloadQuizModal from 'src/components/DownloadQuizModal/DownloadQuizModal';
import ShareFolderModal from 'src/components/ShareFolderModal/ShareFolderModal';
import {
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    TextField,
    IconButton,
    InputAdornment,
    Button,
    Tooltip,
    DialogContentText,
    Menu,
    MenuItem,
    Divider,
    ListItemIcon,
    ListItemText,
    Box,
    FormControl,
    Select,
    List,
    ListItem,
    Stack,
} from '@mui/material';
import {
    Search,
    DeleteOutline,
    Add,
    Upload,
    ContentCopy,
    Edit,
    MoreVert,
    Delete,
    PlayArrow,
    Share,
    ExpandMore,
    ExpandLess,
    ArrowForward,
    Check,
    Close,
    MeetingRoom
} from '@mui/icons-material';

const DashboardV2: React.FC<{ headerRoomSlot?: HTMLDivElement | null }> = ({ headerRoomSlot }) => {
    const navigate = useNavigate();
    const [quizzes, setQuizzes] = useState<QuizType[]>([]);
    const [searchTerm, setSearchTerm] = useState('');
    const [showImportModal, setShowImportModal] = useState<boolean>(false);
    const [folders, setFolders] = useState<FolderType[]>([]);
    const [selectedFolderId, setSelectedFolderId] = useState<string>('');

    const [showErrorDialog, setShowErrorDialog] = useState(false);
    const [openAddFolderDialog, setOpenAddFolderDialog] = useState(false);
    const [newFolderTitle, setNewFolderTitle] = useState('');
    const [openRenameFolderDialog, setOpenRenameFolderDialog] = useState(false);
    const [renameFolderTitle, setRenameFolderTitle] = useState('');
    const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null);
    const [selectedQuizForMenu, setSelectedQuizForMenu] = useState<QuizType | null>(null);
    const [folderMenuAnchor, setFolderMenuAnchor] = useState<null | HTMLElement>(null);
    const [selectedFolderForMenu, setSelectedFolderForMenu] = useState<FolderType | null>(null);
    const [isFolderListExpanded, setIsFolderListExpanded] = useState(true);
    const [openShareFolderDialog, setOpenShareFolderDialog] = useState(false);
    const [folderToShare, setFolderToShare] = useState<FolderType | null>(null);

    // Room management
    const [rooms, setRooms] = useState<RoomType[]>([]);
    const [roomStatuses, setRoomStatuses] = useState<Record<string, RoomStatus>>({});
    const [selectedRoomId, setSelectedRoomId] = useState<string>('');
    const [showRoomOptions, setShowRoomOptions] = useState(true);
    const [showCreateRoom, setShowCreateRoom] = useState(false);
    const [newRoomTitle, setNewRoomTitle] = useState('');
    const [editingRoomId, setEditingRoomId] = useState<string>('');
    const [editRoomTitle, setEditRoomTitle] = useState('');

    useEffect(() => {
        const token = ApiService.getToken();
        if (!token) return;
        let roomsSurfaced = false;
        const surfaceRooms = (statuses: RoomStatus[]) => {
            if (!roomsSurfaced && statuses.some(room => room.quizId || room.participantCount)) {
                roomsSurfaced = true;
                setShowRoomOptions(true);
            }
        };
        return webSocketService.watchRooms(ENV_VARIABLES.VITE_BACKEND_URL, token, (statuses) => {
            setRoomStatuses(Object.fromEntries(statuses.map(status => [status.roomId, status])));
            surfaceRooms(statuses);
        }, (status) => {
            setRoomStatuses(previous => ({ ...previous, [status.roomId]: status }));
            surfaceRooms([status]);
        });
    }, []);

    // Filter quizzes based on search term
    const filteredQuizzes = useMemo(() => {
        return quizzes.filter((quiz) =>
            quiz?.title?.toLowerCase().includes(searchTerm.toLowerCase())
        );
    }, [quizzes, searchTerm]);

    // Group quizzes by folder and ensure all folders are represented
    const quizzesByFolder = useMemo(() => {
        // Start with all folders having empty arrays
        const folderMap: Record<string, QuizType[]> = {};
        
        // Initialize all folders with empty arrays
        folders.forEach(folder => {
            folderMap[folder.title] = [];
        });
        
        // Add quizzes to their respective folders
        filteredQuizzes.forEach(quiz => {
            if (!folderMap[quiz.folderName]) {
                folderMap[quiz.folderName] = [];
            }
            folderMap[quiz.folderName].push(quiz);
        });
        
        return folderMap;
    }, [filteredQuizzes, folders]);

    // Validation function for quizzes
    const validateQuiz = (questions: string[]) => {
        if (!questions || questions.length === 0) {
            return false;
        }

        // Check if I can generate the Template for each question
        // Otherwise the quiz is invalid
        for (const question of questions) {
            try {
                const parsedItem = parse(question);
                Template(parsedItem[0]);
            } catch (error) {
                console.error('Error parsing question:', error);
                return false;
            }
        }

        return true;
    };

    // Search handlers
    const handleSearch = (event: React.ChangeEvent<HTMLInputElement>) => {
        setSearchTerm(event.target.value);
    };

    // Quiz handlers
    const handleRemoveQuiz = async (quiz: QuizType) => {
        try {
            const confirmed = window.confirm('Voulez-vous vraiment supprimer ce quiz?');
            if (confirmed) {
                const result = await ApiService.deleteQuiz(quiz._id);
                if (result !== true) {
                    throw new Error(result as string);
                }
                const updatedQuizzes = quizzes.filter((q) => q._id !== quiz._id);
                setQuizzes(updatedQuizzes);
            }
        } catch (error) {
            console.error('Error removing quiz:', error);
            window.alert('Erreur lors de la suppression du quiz: ' + (error instanceof Error ? error.message : String(error)));
        }
    };

    const handleDuplicateQuiz = async (quiz: QuizType) => {
        try {
            await ApiService.duplicateQuiz(quiz._id);
            if (selectedFolderId == '') {
                const folders = sortFolders(await ApiService.getUserFolders()); // HACK force user folders to load on first load
                // console.log('show all quizzes');
                let quizzes: QuizType[] = [];

                for (const folder of folders) {
                    const folderQuizzes = await ApiService.getFolderContent(folder._id);
                    // console.log('folder: ', folder.title, ' quiz: ', folderQuizzes);
                    addFolderTitleToQuizzes(folderQuizzes, folder.title);
                    quizzes = quizzes.concat(folderQuizzes as QuizType[]);
                }

                setQuizzes(quizzes);
            } else {
                // console.log('show some quizzes');
                const folderQuizzes = await ApiService.getFolderContent(selectedFolderId);
                addFolderTitleToQuizzes(folderQuizzes, selectedFolderId);
                setQuizzes(folderQuizzes as QuizType[]);
            }
        } catch (error) {
            console.error('Error duplicating quiz:', error);
        }
    };

    const handleCreateQuiz = () => {
        navigate('/teacher/editor-quiz/new');
    };

    const handleEditQuiz = (quiz: QuizType) => {
        navigate(`/teacher/editor-quiz/${quiz._id}`);
    };

    const selectRoom = (roomId: string) => {
        setSelectedRoomId(roomId);
        if (roomId) localStorage.setItem('selectedRoomId', roomId);
        else localStorage.removeItem('selectedRoomId');
    };

    const openRoom = (roomId: string) => {
        selectRoom(roomId);
        const liveQuiz = roomStatuses[roomId]?.quizId;
        if (liveQuiz) navigate(`/teacher/manage-room/${liveQuiz}?resumeRoom=${encodeURIComponent(roomId)}`);
    };

    const handleLancerQuiz = (quiz: QuizType) => {
        navigate(`/teacher/manage-room/${quiz._id}`);
    };

    const handleCreateRoom = async () => {
        if (newRoomTitle.trim()) {
            try {
                await ApiService.createRoom(newRoomTitle.trim());
                const updatedRooms = await ApiService.getUserRooms();
                if (Array.isArray(updatedRooms)) {
                    setRooms(updatedRooms);
                    const created = updatedRooms.find(room => room.title === newRoomTitle.trim().toUpperCase());
                    if (created) selectRoom(created._id);
                }
                setNewRoomTitle('');
                setShowCreateRoom(false);
            } catch (error) {
                console.error('Error creating room:', error);
                alert('Erreur lors de la création de la salle');
            }
        }
    };

    const handleEditRoom = (roomId: string) => {
        const room = rooms.find((r) => r._id === roomId);
        if (room) {
            setEditingRoomId(roomId);
            setEditRoomTitle(room.title);
        }
    };

    const handleSaveRoomEdit = async () => {
        if (editRoomTitle.trim() && editingRoomId) {
            try {
                await ApiService.renameRoom(editingRoomId, editRoomTitle.trim());
                const updatedRooms = await ApiService.getUserRooms();
                if (Array.isArray(updatedRooms)) {
                    setRooms(updatedRooms);
                }
                setEditingRoomId('');
                setEditRoomTitle('');
            } catch (error) {
                console.error('Error updating room:', error);
                alert('Erreur lors de la modification de la salle');
            }
        }
    };

    const handleDeleteRoom = async (roomId: string) => {
        const room = rooms.find((r) => r._id === roomId);
        if (room && window.confirm(`Voulez-vous vraiment supprimer la salle "${room.title}"?`)) {
            try {
                await ApiService.deleteRoom(roomId);
                const updatedRooms = await ApiService.getUserRooms();
                if (Array.isArray(updatedRooms)) {
                    setRooms(updatedRooms);
                    if (selectedRoomId === roomId) {
                        selectRoom('');
                    }
                }
            } catch (error) {
                console.error('Error deleting room:', error);
                alert(error instanceof Error ? error.message : 'Erreur lors de la suppression de la salle');
            }
        }
    };

    const handleOnImport = () => {
        setShowImportModal(true);
    };

    // Menu handlers for quiz actions
    const handleMenuOpen = (event: React.MouseEvent<HTMLElement>, quiz: QuizType) => {
        setMenuAnchor(event.currentTarget);
        setSelectedQuizForMenu(quiz);
    };

    const handleMenuClose = () => {
        setMenuAnchor(null);
        setSelectedQuizForMenu(null);
    };

    const handleFolderMenuOpen = (event: React.MouseEvent<HTMLElement>, folder: FolderType) => {
        event.stopPropagation(); // Prevent folder selection when clicking menu
        setFolderMenuAnchor(event.currentTarget);
        setSelectedFolderForMenu(folder);
    };

    const handleFolderMenuClose = () => {
        setFolderMenuAnchor(null);
        setSelectedFolderForMenu(null);
    };

    const handleFolderMenuAction = (action: string) => {
        if (!selectedFolderForMenu) return;

        handleFolderMenuClose();

        switch (action) {
            case 'select':
                setSelectedFolderId(selectedFolderForMenu._id);
                break;
            case 'rename':
                setRenameFolderTitle(selectedFolderForMenu.title);
                setOpenRenameFolderDialog(true);
                break;
            case 'duplicate':
                handleDuplicateFolder();
                break;
            case 'delete':
                handleDeleteFolder();
                break;
            case 'share':
                setFolderToShare(selectedFolderForMenu);
                setOpenShareFolderDialog(true);
                break;
        }
    };

    const handleMenuAction = (action: string) => {
        if (!selectedQuizForMenu) return;

        handleMenuClose();

        switch (action) {
            case 'launch':
                handleLancerQuiz(selectedQuizForMenu);
                break;
            case 'share': {
                const quizUrl = `${window.location.origin}/teacher/share/${selectedQuizForMenu._id}`;
                navigator.clipboard
                    .writeText(quizUrl)
                    .then(() => {
                        alert(
                            `L'URL de partage pour le quiz ${selectedQuizForMenu.title} a été copiée.`
                        );
                    })
                    .catch(() => {
                        alert("Une erreur est survenue lors de la copie de l'URL.");
                    });
                break;
            }
            case 'duplicate':
                handleDuplicateQuiz(selectedQuizForMenu);
                break;
            case 'delete':
                handleRemoveQuiz(selectedQuizForMenu);
                break;
        }
    };

    // Folder expansion handlers

    const toggleAllFolders = () => {
        setIsFolderListExpanded(!isFolderListExpanded);
    };

    const handleShowAllQuizzes = () => {
        setSelectedFolderId('');
    };

    const handleCreateFolder = async () => {
        setOpenAddFolderDialog(true);
    };

    const handleConfirmCreateFolder = async () => {
        try {
            if (newFolderTitle.trim()) {
                await ApiService.createFolder(newFolderTitle.trim());
                const userFolders = await ApiService.getUserFolders();
                const sortedFolders = sortFolders(userFolders);
                setFolders(sortedFolders);
                const newlyCreatedFolder = userFolders.find(folder => 
                    folder.title === newFolderTitle.trim()
                ) as FolderType;
                setSelectedFolderId(newlyCreatedFolder._id);
                setNewFolderTitle('');
                setOpenAddFolderDialog(false);
            }
        } catch (error) {
            console.error('Error creating folder:', error);
        }
    };

    const handleCancelCreateFolder = () => {
        setNewFolderTitle('');
        setOpenAddFolderDialog(false);
    };

    const handleDeleteFolder = async () => {
        const folderToDelete =
            selectedFolderForMenu || folders.find((f) => f._id === selectedFolderId);
        if (!folderToDelete) return;

        try {
            const confirmed = window.confirm(
                `Voulez-vous vraiment supprimer le dossier "${folderToDelete.title}"?`
            );
            if (confirmed) {
                await ApiService.deleteFolder(folderToDelete._id);
                const userFolders = await ApiService.getUserFolders();
                const sortedFolders = sortFolders(userFolders);
                setFolders(sortedFolders);

                const folders = await ApiService.getUserFolders(); // HACK force user folders to load on first load
                let quizzes: QuizType[] = [];

                for (const folder of folders) {
                    const folderQuizzes = await ApiService.getFolderContent(folder._id);
                    quizzes = quizzes.concat(folderQuizzes as QuizType[]);
                }

                setQuizzes(quizzes);
                if (selectedFolderId === folderToDelete._id) {
                    setSelectedFolderId('');
                }
            }
        } catch (error) {
            console.error('Error deleting folder:', error);
        }
    };

    const handleConfirmRenameFolder = async () => {
        try {
            if (renameFolderTitle.trim()) {
                const currentFolder = folders.find((folder) => folder._id === selectedFolderId);
                const oldTitle = currentFolder ? currentFolder.title : '';
                const result = await ApiService.renameFolder(
                    selectedFolderId,
                    renameFolderTitle.trim()
                );

                if (result !== true) {
                    window.alert(`Une erreur est survenue: ${result}`);
                    return;
                }

                const userFolders = await ApiService.getUserFolders();
                const sortedFolders = sortFolders(userFolders);
                setFolders(sortedFolders);
                // Update the folderName in existing quizzes
                setQuizzes((prev) =>
                    prev.map((quiz) =>
                        quiz.folderName === oldTitle
                            ? { ...quiz, folderName: renameFolderTitle.trim() }
                            : quiz
                    )
                );
                setRenameFolderTitle('');
                setOpenRenameFolderDialog(false);
            }
        } catch (error) {
            console.error('Error renaming folder:', error);
            alert('Erreur lors du renommage du dossier: ' + error);
        }
    };

    const handleCancelRenameFolder = () => {
        setRenameFolderTitle('');
        setOpenRenameFolderDialog(false);
    };

    const handleDuplicateFolder = async () => {
        const folderToDuplicate =
            selectedFolderForMenu || folders.find((f) => f._id === selectedFolderId);
        if (!folderToDuplicate) return;

        try {
            await ApiService.duplicateFolder(folderToDuplicate._id);
            const userFolders = await ApiService.getUserFolders();
            const sortedFolders = sortFolders(userFolders);
            setFolders(sortedFolders);
            const newlyCreatedFolder = userFolders[userFolders.length - 1] as FolderType;
            setSelectedFolderId(newlyCreatedFolder._id);
        } catch (error) {
            console.error('Error duplicating folder:', error);
        }
    };

    // Helper function for consistent alphabetical sorting
    const alphabeticalSort = (a: string, b: string): number => {
        return a.localeCompare(b);
    };

    // Helper function to sort folders alphabetically
    const sortFolders = (folders: FolderType[]): FolderType[] => {
        return [...folders].sort((a, b) => alphabeticalSort(a.title, b.title));
    };

    // useEffect hooks for data fetching
    useEffect(() => {
        const fetchData = async () => {
            const isLoggedIn = ApiService.isLoggedIn();

            if (!isLoggedIn) {
                navigate('/teacher/login');
            } else {
                try {
                    const userFolders = await ApiService.getUserFolders();
                    const sortedFolders = sortFolders(userFolders);
                    setFolders(sortedFolders);
                } catch (error) {
                    console.error('Error fetching user folders:', error);
                    setFolders([]);
                }

                try {
                    const userRooms = await ApiService.getUserRooms();
                    if (Array.isArray(userRooms)) {
                        setRooms(userRooms);
                        // Set default to latest used room
                        const latestRoomId = localStorage.getItem('selectedRoomId');
                        if (latestRoomId && userRooms.some((room) => room._id === latestRoomId)) {
                            setSelectedRoomId(latestRoomId);
                        } else if (userRooms.length > 0) {
                            const fallbackRoomId = userRooms[userRooms.length - 1]._id;
                            setSelectedRoomId(fallbackRoomId);
                            localStorage.setItem('selectedRoomId', fallbackRoomId);
                        }
                    }
                } catch (error) {
                    console.error('Error fetching user rooms:', error);
                    setRooms([]);
                }
            }
        };

        fetchData();
    }, [navigate]);

    useEffect(() => {
        const fetchQuizzesForFolder = async () => {
            if (selectedFolderId == '') {
                const folders = await ApiService.getUserFolders(); // HACK force user folders to load on first load
                let quizzes: QuizType[] = [];

                for (const folder of folders) {
                    const folderQuizzes = await ApiService.getFolderContent(folder._id);
                    addFolderTitleToQuizzes(folderQuizzes, folder.title);
                    quizzes = quizzes.concat(folderQuizzes as QuizType[]);
                }

                setQuizzes(quizzes);
            } else {
                const folderQuizzes = await ApiService.getFolderContent(selectedFolderId);
                const folderTitle =
                    folders.find((folder) => folder._id === selectedFolderId)?.title || '';
                addFolderTitleToQuizzes(folderQuizzes, folderTitle);
                setQuizzes(folderQuizzes as QuizType[]);
            }
        };

        fetchQuizzesForFolder();
    }, [selectedFolderId, folders]);

    const roomPicker = (
        <div className="d-flex align-items-center" data-testid="room-select-container">
            <FormControl size="small" sx={{ maxWidth: { xs: 140, sm: 220 } }}>
                <Select
                    id="room-select"
                    data-testid="room-select"
                    aria-label="Salle"
                    SelectDisplayProps={{ 'data-testid': 'room-select-display' } as React.HTMLAttributes<HTMLDivElement>}
                    value={selectedRoomId}
                    onChange={(e) => selectRoom(e.target.value)}
                    displayEmpty
                    className="bg-white"
                    sx={{
                        color: 'primary.main',
                        fontWeight: 700,
                        fontSize: '0.875rem',
                        borderRadius: '0.25rem',
                        minHeight: '31px',
                        '& .MuiOutlinedInput-notchedOutline': {
                            borderColor: 'primary.main',
                        },
                        '&:hover .MuiOutlinedInput-notchedOutline': {
                            borderColor: 'primary.main',
                        },
                        '&.Mui-focused .MuiOutlinedInput-notchedOutline': {
                            borderColor: 'primary.main',
                            borderWidth: 1,
                        },
                        '& .MuiSelect-icon': {
                            color: 'primary.main',
                        },
                        '& .MuiSelect-select': {
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.35rem',
                            py: '0.25rem',
                            pl: '0.5rem',
                            pr: '1.75rem !important',
                        },
                    }}
                    renderValue={(selected) => {
                        const roomIcon = <MeetingRoom fontSize="small" aria-hidden="true" />;
                        if (!selected) {
                            return (
                                <>
                                    {roomIcon}
                                    <em className="text-muted fw-normal">Aucune salle</em>
                                </>
                            );
                        }
                        const room = rooms.find((r) => r._id === selected);
                        return (
                            <>
                                {roomIcon}
                                <span className={roomStatuses[selected]?.quizId ? 'text-success' : undefined}>{room?.title}</span>
                            </>
                        );
                    }}
                >
                    <MenuItem value="">
                        <em>Aucune salle sélectionnée</em>
                    </MenuItem>
                    {sortRooms(rooms).map((room) => (
                        <MenuItem
                            key={room._id}
                            value={room._id}
                            onClick={() => { if (roomStatuses[room._id]?.quizId) openRoom(room._id); }}
                        >
                            {room.title}{' '}
                            <span className={`ms-3 small ${roomStatuses[room._id]?.quizId ? 'text-success' : 'text-muted'}`}>
                                {roomStatuses[room._id]?.quizId ? 'En cours' : 'En attente'}
                            </span>
                        </MenuItem>
                    ))}
                </Select>
            </FormControl>
        </div>
    );

    return (
        <div className="content-container">
            <div className="w-100 p-0 content-full-width">
                {headerRoomSlot && createPortal(roomPicker, headerRoomSlot)}
                <section className="bg-white border-bottom shadow-sm px-3 py-3" aria-labelledby="teacher-dashboard-title">
                    <div className="row g-3 align-items-center">
                        <div className="col-md-4">
                            <h1 id="teacher-dashboard-title" className="h3 mb-0 text-dark fw-bold">Tableau de bord</h1>
                        </div>
                        <div className="col-md-8">
                            <div className="d-flex justify-content-end align-items-center flex-wrap gap-2">
                                <TextField
                                    onChange={handleSearch}
                                    value={searchTerm}
                                    placeholder="Rechercher un quiz"
                                    aria-label="Rechercher un quiz"
                                    className="rounded"
                                    sx={{
                                        width: { xs: 160, sm: 240 },
                                        '& .MuiOutlinedInput-root': {
                                            height: 40,
                                            color: 'primary.main',
                                            borderRadius: '0.25rem',
                                            backgroundColor: '#fff',
                                            '& fieldset': {
                                                borderColor: 'primary.main',
                                            },
                                            '&:hover fieldset': {
                                                borderColor: 'primary.main',
                                            },
                                            '&.Mui-focused fieldset': {
                                                borderColor: 'primary.main',
                                                borderWidth: 1,
                                            },
                                        },
                                        '& .MuiOutlinedInput-input': {
                                            py: 0,
                                            fontSize: '0.875rem',
                                        },
                                    }}
                                    slotProps={{
                                        input: {
                                            startAdornment: (
                                                <InputAdornment position="start">
                                                    <Search fontSize="small" color="primary" />
                                                </InputAdornment>
                                            )
                                        }
                                    }}
                                />

                                <Button
                                    variant="outlined"
                                    color="primary"
                                    startIcon={<Add />}
                                    onClick={handleCreateQuiz}
                                    className="btn btn-outline-primary rounded px-3 py-1"
                                    sx={{ height: 40 }}
                                >
                                    <span className="fw-bold h6 mb-0">Nouveau quiz</span>
                                </Button>

                                <Button
                                    variant="outlined"
                                    color="primary"
                                    startIcon={<Upload />}
                                    onClick={handleOnImport}
                                    className="btn btn-outline-primary rounded"
                                    sx={{ height: 40 }}
                                >
                                    <span className="fw-bold h6 mb-0">Importer</span>
                                </Button>
                            </div>
                        </div>
                        {headerRoomSlot === undefined && <div className="col-12">{roomPicker}</div>}
                    </div>
                </section>

                {/* Main Layout */}
                <div className="row g-0 ">
                    {/* Left Sidebar */}
                    <div className="col-lg-4 col-md-4 bg-white border-end shadow-sm">
                        <div className="p-3 h-100">

                            {/* Folders Section */}
                            <div className="bg-light rounded-3 shadow-sm p-3 mb-3">
                                <div className="d-flex justify-content-between align-items-center mb-3">
                                    <Tooltip title="Afficher tous les quiz" placement="top">
                                        <Button
                                            variant="text"
                                            onClick={handleShowAllQuizzes}
                                            className="p-0 text-dark fw-bolder fs-5"
                                        >
                                            Dossiers 
                                        </Button>
                                    </Tooltip>
                                    <Tooltip
                                        title={
                                            isFolderListExpanded
                                                ? 'Masquer les dossiers'
                                                : 'Afficher les dossiers'
                                        }
                                        placement="top"
                                    >
                                        <IconButton
                                            onClick={toggleAllFolders}
                                            size="small"
                                            color="primary"
                                        >
                                            {isFolderListExpanded ? <ExpandLess /> : <ExpandMore />}
                                        </IconButton>
                                    </Tooltip>
                                </div>{' '}
                                {isFolderListExpanded && (
                                    <div>
                                        <div className="folder-list mb-3">
                                            {sortFolders(folders).map((folder, index) => (
                                                <React.Fragment key={folder._id}>
                                                    <div className="folder-item d-flex align-items-center">
                                                        <Button
                                                            variant="text"
                                                            className={`justify-content-start text-start flex-fill text-decoration-none ${selectedFolderId === folder._id
                                                                ? 'bg-primary bg-opacity-10'
                                                                : ''
                                                                }`}
                                                            onClick={() =>
                                                                setSelectedFolderId(
                                                                    selectedFolderId === folder._id
                                                                        ? ''
                                                                        : folder._id
                                                                )
                                                            }
                                                        >
                                                            <span className="flex-fill text-truncate">
                                                                {folder.title}
                                                            </span>
                                                        </Button>
                                                        <IconButton
                                                            size="small"
                                                            onClick={(e) =>
                                                                handleFolderMenuOpen(e, folder)
                                                            }
                                                            className="ms-1"
                                                        >
                                                            <MoreVert
                                                                style={{ fontSize: '1.5rem' }}
                                                            />
                                                        </IconButton>
                                                    </div>
                                                    {index < folders.length - 1 && (
                                                        <div className="my-1 border-top"></div>
                                                    )}
                                                </React.Fragment>
                                            ))}
                                        </div>

                                        {/* Add Folder Button */}
                                        <div className="text-center">
                                            <button
                                                data-testid="create-folder-btn"
                                                className="btn btn-outline-primary btn-sm w-100 d-flex align-items-center justify-content-center"
                                                onClick={handleCreateFolder}
                                            >
                                                <Add
                                                    style={{ fontSize: '1rem' }}
                                                    className="me-2"
                                                />
                                                Nouveau dossier
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>

                            {/* Room Management Section */}
                            <div className="bg-light rounded-3 shadow-sm p-3 mt-3">
                                <div className="d-flex justify-content-between align-items-center mb-3">
                                    <Button
                                        variant="text"
                                        onClick={() => setShowRoomOptions(!showRoomOptions)}
                                        className="p-0 text-dark fw-bolder fs-5"
                                    >
                                        Salles
                                    </Button>
                                    <Tooltip
                                        title={
                                            showRoomOptions
                                                ? 'Masquer les salles'
                                                : 'Afficher les salles'
                                        }
                                        placement="top"
                                    >
                                        <IconButton
                                            onClick={() => setShowRoomOptions(!showRoomOptions)}
                                            size="small"
                                            color="primary"
                                        >
                                            {showRoomOptions ? <ExpandLess /> : <ExpandMore />}
                                        </IconButton>
                                    </Tooltip>
                                </div>

                                {showRoomOptions && (
                                    <div>
                                        {/* Room Management */}
                                        <Box mb={3}>
                                            <List disablePadding>
                                                {sortRooms(rooms).map((room, idx) => {
                                                    const isEditing = editingRoomId === room._id;
                                                    const status = roomStatuses[room._id];
                                                    const active = Boolean(status?.quizId);
                                                    const count = status?.participantCount ?? 0;

                                                    return (
                                                        <Box key={room._id} component="li">
                                                            <ListItem
                                                                disableGutters
                                                                secondaryAction={
                                                                    isEditing ? (
                                                                        <Stack direction="row" spacing={0.5}>
                                                                            <Tooltip title="Sauvegarder">
                                                                                <span>
                                                                                    <IconButton
                                                                                        color="success"
                                                                                        size="small"
                                                                                        onClick={handleSaveRoomEdit}
                                                                                        disabled={!editRoomTitle.trim()}
                                                                                        aria-label="sauvegarder"
                                                                                    >
                                                                                        <Check fontSize="small" />
                                                                                    </IconButton>
                                                                                </span>
                                                                            </Tooltip>

                                                                            <Tooltip title="Annuler">
                                                                                <IconButton
                                                                                    size="small"
                                                                                    onClick={() => {
                                                                                        setEditingRoomId("");
                                                                                        setEditRoomTitle("");
                                                                                    }}
                                                                                    aria-label="annuler"
                                                                                >
                                                                                    <Close fontSize="small" />
                                                                                </IconButton>
                                                                            </Tooltip>
                                                                        </Stack>
                                                                    ) : (
                                                                        <Stack direction="row" spacing={0.5}>
                                                                            <Tooltip title="Modifier">
                                                                                <IconButton
                                                                                    size="small"
                                                                                    color="primary"
                                                                                    onClick={() => handleEditRoom(room._id)}
                                                                                    aria-label="modifier"
                                                                                >
                                                                                    <Edit fontSize="small" />
                                                                                </IconButton>
                                                                            </Tooltip>

                                                                            <Tooltip title={active ? 'Terminez le quiz avant de supprimer cette salle' : 'Supprimer'}>
                                                                                <span>
                                                                                    <IconButton
                                                                                        size="small"
                                                                                        color="error"
                                                                                        disabled={active}
                                                                                        onClick={() => handleDeleteRoom(room._id)}
                                                                                        aria-label="supprimer"
                                                                                    >
                                                                                        <DeleteOutline fontSize="small" />
                                                                                    </IconButton>
                                                                                </span>
                                                                            </Tooltip>
                                                                        </Stack>
                                                                    )
                                                                }
                                                            >
                                                                {isEditing ? (
                                                                    <TextField
                                                                        size="small"
                                                                        value={editRoomTitle}
                                                                        onChange={(e) => setEditRoomTitle(e.target.value.toUpperCase())}
                                                                        autoFocus
                                                                        fullWidth
                                                                        placeholder="Titre de la salle"
                                                                    />
                                                                ) : (
                                                                    <>
                                                                        <ListItemIcon sx={{ minWidth: 0, mr: 1 }} />
                                                                        <ListItemText
                                                                            primary={
                                                                                <Tooltip title={active ? 'Rejoindre le quiz en cours' : ''} describeChild>
                                                                                    <Button
                                                                                        variant="text"
                                                                                        className={active ? 'p-0 text-start' : 'text-dark p-0 text-start'}
                                                                                        sx={{ minWidth: 0, textTransform: 'none' }}
                                                                                        endIcon={active ? <ArrowForward aria-hidden="true" /> : undefined}
                                                                                        onClick={() => openRoom(room._id)}
                                                                                    >
                                                                                        <span className={active ? 'text-decoration-underline' : undefined}>{room.title}</span>
                                                                                    </Button>
                                                                                </Tooltip>
                                                                            }
                                                                            secondary={
                                                                                <>
                                                                                    <span className={active ? 'text-success fw-semibold' : undefined}>{active ? 'En cours' : 'En attente'}</span>
                                                                                    {active && status?.quizTitle && <> · {status.quizTitle}</>}
                                                                                    <br />
                                                                                    {count} {active ? (count === 1 ? 'participant' : 'participants') : 'en salle d’attente'}
                                                                                </>
                                                                            }
                                                                        />
                                                                    </>
                                                                )}
                                                            </ListItem>

                                                            {idx < rooms.length - 1 && <Divider component="li" />}
                                                        </Box>
                                                    );
                                                })}
                                            </List>
                                        </Box>

                                        {/* Create Room Section */}
                                        {!showCreateRoom ? (
                                            <button
                                                data-testid="create-room-btn"
                                                className="btn btn-outline-primary btn-sm w-100 mb-3 d-flex align-items-center justify-content-center"
                                                onClick={() => setShowCreateRoom(true)}
                                            >
                                                <Add
                                                    style={{ fontSize: '1rem' }}
                                                    className="me-2"
                                                />
                                                Nouvelle salle
                                            </button>
                                        ) : (
                                            <div className="mb-3">
                                                <input
                                                    data-testid="room-name-input"
                                                    type="text"
                                                    className="form-control form-control-sm mb-2"
                                                    placeholder="Nom de la salle"
                                                    value={newRoomTitle}
                                                    onChange={(e) =>
                                                        setNewRoomTitle(
                                                            e.target.value.toUpperCase()
                                                        )
                                                    }
                                                    autoFocus
                                                />
                                                <div className="d-flex gap-2">
                                                    <button
                                                        className="btn btn-success btn-sm flex-fill"
                                                        onClick={handleCreateRoom}
                                                        disabled={!newRoomTitle.trim()}
                                                    >
                                                        Créer
                                                    </button>
                                                    <button
                                                        className="btn btn-outline-secondary btn-sm flex-fill"
                                                        onClick={() => {
                                                            setShowCreateRoom(false);
                                                            setNewRoomTitle('');
                                                        }}
                                                    >
                                                        Annuler
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* Main Content Area */}
                    <div className="col-lg-8 col-md-7 bg-white shadow-sm">
                        <div className="p-4 h-100">
                            {/* Quiz List */}
                            <div className="list">
                                {Object.keys(quizzesByFolder)
                                    .sort(alphabeticalSort)
                                    .map((folderName) => (
                                    <div
                                        key={folderName}
                                        className="card folder-card my-5 rounded-3 shadow-sm border"
                                    >
                                        <div className="folder-tab">{folderName}</div>
                                        <div className="card-body">
                                            {quizzesByFolder[folderName].length === 0 ? (
                                                <div className="text-center text-muted py-4">
                                                    <em>Aucun quiz dans ce dossier</em>
                                                </div>
                                            ) : (
                                                quizzesByFolder[folderName].map(
                                                    (quiz: QuizType, index: number) => (
                                                        <div key={quiz._id}>
                                                            <div className="quiz d-flex align-items-center py-2 w-100">
                                                                <div className="title flex-fill d-flex align-items-center gap-3">
                                                                    <Tooltip
                                                                        title="Démarrer le quiz"
                                                                        placement="top-start"
                                                                    >
                                                                        <IconButton
                                                                            color="primary"
                                                                            size="large"
                                                                            aria-label="Démarrer le quiz"
                                                                            className="border border-2 border-primary rounded-circle"
                                                                            onClick={() =>
                                                                                handleLancerQuiz(quiz)
                                                                            }
                                                                            disabled={
                                                                                !validateQuiz(
                                                                                    quiz.content
                                                                                )
                                                                            }
                                                                        >
                                                                            <PlayArrow />
                                                                        </IconButton>
                                                                    </Tooltip>
                                                                    <div className="h5 fw-bold pt-2">
                                                                        {`${quiz.title} (${quiz.content.length
                                                                            } question${quiz.content.length > 1
                                                                                ? 's'
                                                                                : ''
                                                                            })`}
                                                                    </div>
                                                                </div>

                                                                <div className="actions flex-shrink-0 d-flex align-items-center gap-1">

                                                                    <Tooltip
                                                                        title="Modifier"
                                                                        placement="top"
                                                                    >
                                                                        <IconButton
                                                                            onClick={() =>
                                                                                handleEditQuiz(quiz)
                                                                            }
                                                                            color="primary"
                                                                            size="small"
                                                                            aria-label="Modifier"
                                                                        >
                                                                            <Edit fontSize="small" />
                                                                        </IconButton>
                                                                    </Tooltip>

                                                                    <div className="dashboard">
                                                                        <DownloadQuizModal
                                                                            quiz={quiz}
                                                                        />
                                                                    </div>

                                                                    <Tooltip
                                                                        title="Plus d'actions"
                                                                        placement="top"
                                                                    >
                                                                        <IconButton
                                                                            onClick={(event) =>
                                                                                handleMenuOpen(
                                                                                    event,
                                                                                    quiz
                                                                                )
                                                                            }
                                                                            size="small"
                                                                            aria-label="Plus d'actions"
                                                                        >
                                                                            <MoreVert
                                                                                style={{
                                                                                    fontSize: '1.5rem'
                                                                                }}
                                                                            />
                                                                        </IconButton>
                                                                    </Tooltip>
                                                                </div>
                                                            </div>
                                                            {index < quizzesByFolder[folderName].length - 1 && (
                                                                <div className="my-1 border-top"></div>
                                                            )}
                                                        </div>
                                                    )
                                                )
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>

                {/* Dialogs */}

                {/* Folder Menu */}
                <Menu
                    anchorEl={folderMenuAnchor}
                    open={Boolean(folderMenuAnchor)}
                    onClose={handleFolderMenuClose}
                    anchorOrigin={{
                        vertical: 'bottom',
                        horizontal: 'right'
                    }}
                    transformOrigin={{
                        vertical: 'top',
                        horizontal: 'right'
                    }}
                >
                    {/* Rename */}
                    <MenuItem onClick={() => handleFolderMenuAction("rename")}>
                        <ListItemIcon>
                            <Edit fontSize="small" sx={{ color: "primary.main" }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Renommer"
                        />
                    </MenuItem>
                    {/* Duplicate */}
                    <MenuItem onClick={() => handleFolderMenuAction("duplicate")}>
                        <ListItemIcon>
                            <ContentCopy fontSize="small" sx={{ color: "primary.main" }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Dupliquer"
                        />
                    </MenuItem>
                    {/* Share */}
                    <MenuItem onClick={() => handleFolderMenuAction("share")}>
                        <ListItemIcon>
                            <Share fontSize="small" sx={{ color: "primary.main" }} />
                        </ListItemIcon>
                        <ListItemText primary="Partager" />
                    </MenuItem>
                    <Divider />
                    {/* Delete */}
                    <MenuItem onClick={() => handleFolderMenuAction("delete")}>
                        <ListItemIcon>
                            <DeleteOutline fontSize="small" sx={{ color: "error.main" }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Supprimer"
                        />
                    </MenuItem>
                </Menu>

                {/* Share Folder Modal */}
                <ShareFolderModal
                    open={openShareFolderDialog}
                    folder={folderToShare}
                    onClose={() => {
                        setOpenShareFolderDialog(false);
                        setFolderToShare(null);
                    }}
                />

                {/* Error Dialog */}
                <Dialog open={showErrorDialog} onClose={() => setShowErrorDialog(false)}>
                    <DialogTitle>Erreur</DialogTitle>
                    <DialogContent>
                        <DialogContentText>Une erreur est survenue.</DialogContentText>
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={() => setShowErrorDialog(false)}>Fermer</Button>
                    </DialogActions>
                </Dialog>

                {/* Folder Creation Dialog */}
                <Dialog open={openAddFolderDialog} onClose={handleCancelCreateFolder} fullWidth>
                    <DialogTitle>Créer un nouveau dossier</DialogTitle>
                    <DialogContent dividers>
                        <ValidatedTextField
                            fieldPath="folder.title"
                            initialValue={newFolderTitle}
                            onValueChange={(value) => setNewFolderTitle(value)}
                            label="Titre du dossier"
                            fullWidth
                            autoFocus
                            variant="outlined"
                            margin="normal"
                        />
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={handleCancelCreateFolder}>Annuler</Button>
                        <Button onClick={handleConfirmCreateFolder} variant="contained">
                            Créer
                        </Button>
                    </DialogActions>
                </Dialog>

                {/* Folder Rename Dialog */}
                <Dialog open={openRenameFolderDialog} onClose={handleCancelRenameFolder} fullWidth>
                    <DialogTitle>Renommer le dossier</DialogTitle>
                    <DialogContent dividers>
                        <ValidatedTextField
                            fieldPath="folder.title"
                            initialValue={renameFolderTitle}
                            onValueChange={(value) => setRenameFolderTitle(value)}
                            label="Nouveau titre du dossier"
                            fullWidth
                            autoFocus
                            variant="outlined"
                            margin="normal"
                        />
                    </DialogContent>
                    <DialogActions>
                        <Button onClick={handleCancelRenameFolder}>Annuler</Button>
                        <Button onClick={handleConfirmRenameFolder} variant="contained">
                            Renommer
                        </Button>
                    </DialogActions>
                </Dialog>

                {/* Quiz Actions Dropdown Menu */}
                <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={handleMenuClose}>
                    <MenuItem onClick={() => handleMenuAction('share')}>
                        <ListItemIcon>
                            <Share fontSize="small" sx={{ color: 'primary.main' }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Partager"
                        />
                    </MenuItem>
                    {/* Duplicate */}
                    <MenuItem onClick={() => handleMenuAction("duplicate")}>
                        <ListItemIcon>
                            <ContentCopy fontSize="small" sx={{ color: "primary.main" }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Dupliquer"
                        />
                    </MenuItem>
                    <Divider />
                    {/* Delete */}
                    <MenuItem onClick={() => handleMenuAction("delete")}>
                        <ListItemIcon>
                            <Delete fontSize="small" sx={{ color: "error.main" }} />
                        </ListItemIcon>
                        <ListItemText
                            primary="Supprimer"
                        />
                    </MenuItem>
                </Menu>

                {/* Import Modal */}
                <ImportModal
                    open={showImportModal}
                    handleOnClose={() => setShowImportModal(false)}
                    handleOnImport={handleOnImport}
                    selectedFolder={selectedFolderId}
                />
            </div>
        </div>
    );
};

export default DashboardV2;

// Helper function to add folder title to quizzes
function addFolderTitleToQuizzes(folderQuizzes: string | QuizType[], folderName: string) {
    if (Array.isArray(folderQuizzes))
        folderQuizzes.forEach((quiz) => {
            quiz.folderName = folderName;
            // console.log(`quiz: ${quiz.title} folder: ${quiz.folderName}`);
        });
}

// Helper function for alphabetical sorting
function alphabeticalRoomSort<T extends { title: string }>(items: T[]): T[] {
    return items.sort((a, b) => a.title.localeCompare(b.title));
}

// Helper function to sort rooms alphabetically
function sortRooms(rooms: RoomType[]): RoomType[] {
    return alphabeticalRoomSort(rooms);
}
