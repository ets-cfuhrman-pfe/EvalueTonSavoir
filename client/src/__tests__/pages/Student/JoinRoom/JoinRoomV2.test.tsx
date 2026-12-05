import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import JoinRoomV2 from 'src/pages/Student/JoinRoom/JoinRoomV2';
import webSocketService from 'src/services/WebsocketService';
import ApiService from 'src/services/ApiService';
import ValidationService from 'src/services/ValidationService';
import { parse } from 'gift-pegjs';

// Mock dependencies
jest.mock('src/services/WebsocketService');
jest.mock('src/services/ApiService');
jest.mock('src/services/ValidationService');

const mockNavigate = jest.fn();
let mockSearchParams = new URLSearchParams();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
  useSearchParams: () => [mockSearchParams],
  useBeforeUnload: jest.fn(),
}));

jest.mock('src/components/StudentModeQuiz/StudentModeQuizV2', () => () => <div data-testid="student-mode-quiz">Student Mode Quiz</div>);
jest.mock('src/components/DisconnectButton/DisconnectButton', () => ({ onReturn }: any) => (
  <button onClick={onReturn} data-testid="disconnect-button">Disconnect</button>
));
jest.mock('src/components/ValidatedTextField/ValidatedTextField', () => ({ onValueChange, initialValue, label }: any) => (
  <input
    data-testid={`input-${label}`}
    defaultValue={initialValue}
    onChange={(e) => onValueChange(e.target.value, true)}
  />
));
jest.mock('src/components/LoginContainer/LoginContainer', () => ({ children, title, error }: any) => (
  <div data-testid="login-container">
    <h1>{title}</h1>
    {error && <div data-testid="error-message">{error}</div>}
    {children}
  </div>
));

describe('JoinRoomV2 Component', () => {
  const mockSocket = {
    on: jest.fn(),
    emit: jest.fn(),
    connected: false,
    disconnect: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSearchParams = new URLSearchParams();
    (webSocketService.connect as jest.Mock).mockReturnValue(mockSocket);
    (ApiService.getUsername as jest.Mock).mockReturnValue('TestUser');
    (ValidationService.validateField as jest.Mock).mockReturnValue({ isValid: true, errors: [] });
  });

  test('should render login form initially', () => {
    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    expect(screen.getByTestId('login-container')).toBeInTheDocument();
    expect(screen.getByTestId("input-Nom d'utilisateur")).toHaveValue('TestUser');
    expect(screen.getByTestId("input-Nom de la salle")).toBeInTheDocument();
  });

  test('should handle "io server disconnect" correctly', async () => {
    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    // Simulate socket connection
    const connectCallback = mockSocket.on.mock.calls.find(call => call[0] === 'disconnect')?.[1];
    expect(connectCallback).toBeDefined();

    // Trigger disconnect
    act(() => {
      connectCallback('io server disconnect');
    });

    await waitFor(() => {
      expect(webSocketService.disconnect).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/student/join-room', { replace: true });
    });
  });

  test('uppercases lowercase roomName from QR/join links before joining', async () => {
    mockSearchParams = new URLSearchParams('roomName=demo-room&roomId=abc123');

    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Rejoindre la salle DEMO-ROOM')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Rejoindre avec QR Code' }));

    expect(webSocketService.joinRoom).toHaveBeenCalledWith('DEMO-ROOM', 'TestUser', 'abc123');
    expect(ValidationService.validateField).not.toHaveBeenCalledWith(
      'room.name',
      expect.anything(),
      expect.anything()
    );
  });

  test('uppercases lowercase roomName-only join links', async () => {
    mockSearchParams = new URLSearchParams('roomName=demo room');

    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Rejoindre la salle DEMO ROOM')).toBeInTheDocument();
    });
    expect(ValidationService.validateField).toHaveBeenCalledWith('room.name', 'DEMO ROOM', { required: true });

    fireEvent.click(screen.getByRole('button', { name: 'Rejoindre avec QR Code' }));
    expect(webSocketService.joinRoom).toHaveBeenCalledWith('DEMO ROOM', 'TestUser', undefined);
  });

  test('should join room and show waiting screen', async () => {
    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    // Fill in room name
    const roomInput = screen.getByTestId("input-Nom de la salle");
    fireEvent.change(roomInput, { target: { value: 'ROOM1' } });

    // Click join button
    const joinButton = screen.getByText('Rejoindre');
    fireEvent.click(joinButton);

    expect(webSocketService.joinRoom).toHaveBeenCalledWith('ROOM1', 'TestUser', undefined);

    // Simulate join success
    const joinSuccessCallback = mockSocket.on.mock.calls.find(call => call[0] === 'join-success')?.[1];
    act(() => {
      joinSuccessCallback('ROOM1');
    });

    await waitFor(() => {
      expect(screen.getByText('Salle: ROOM1')).toBeInTheDocument();
      expect(screen.getByText('En attente que le professeur lance le questionnaire...')).toBeInTheDocument();
    });
  });

  test('returns to the same waiting room when the quiz ends', async () => {
    render(
      <MemoryRouter>
        <JoinRoomV2 />
      </MemoryRouter>
    );

    // Join a room first to set some state
    const roomInput = screen.getByTestId("input-Nom de la salle");
    fireEvent.change(roomInput, { target: { value: 'ROOM1' } });
    const joinButton = screen.getByText('Rejoindre');
    fireEvent.click(joinButton);

    // Simulate join success
    const joinSuccessCallback = mockSocket.on.mock.calls.find(call => call[0] === 'join-success')?.[1];
    act(() => {
      joinSuccessCallback('ROOM1');
    });

    await waitFor(() => {
      expect(screen.getByText('Salle: ROOM1')).toBeInTheDocument();
    });

    // Now trigger end-quiz
    const endQuizCallback = mockSocket.on.mock.calls.find(call => call[0] === 'end-quiz')?.[1];
    expect(endQuizCallback).toBeDefined();

    act(() => {
      endQuizCallback();
    });

    await waitFor(() => {
      expect(webSocketService.disconnect).not.toHaveBeenCalled();
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(screen.getByText('Salle: ROOM1')).toBeVisible();
      expect(screen.getByText('En attente que le professeur lance le questionnaire...')).toBeVisible();
    });
  });

  describe('when a late join replays the teacher-mode launch', () => {
    let launch: (launchId: string) => void;

    beforeEach(() => {
      render(<MemoryRouter><JoinRoomV2 /></MemoryRouter>);
      fireEvent.change(screen.getByTestId('input-Nom de la salle'), { target: { value: 'ROOM1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Rejoindre' }));

      const receive = (event: string, payload: unknown) => {
        const handler = mockSocket.on.mock.calls.find(([name]) => name === event)?.[1];
        act(() => handler(payload));
      };
      const quiz = (launchId: string) => ({
        launchId,
        quizTitle: 'Live quiz',
        questions: ['Two plus two is four. {TRUE}', 'Three is even. {FALSE}'].map((gift, index) => ({
          question: { ...parse(gift)[0], id: String(index + 1) },
        })),
      });
      launch = (launchId) => {
        const payload = quiz(launchId);
        receive('launch-teacher-mode', payload);
        receive('next-question', payload.questions[0]);
      };

      receive('join-success', 'ROOM1');
      launch('first-launch');
      fireEvent.click(screen.getByRole('button', { name: 'Vrai' }));
      fireEvent.click(screen.getByRole('button', { name: 'Répondre' }));
      expect(webSocketService.submitAnswer).toHaveBeenCalledWith({
        roomName: 'ROOM1', username: 'TestUser', idQuestion: 1, answer: [true], launchId: 'first-launch',
      }, expect.any(Function));
      expect(screen.queryByTestId('waiting-for-next-question')).toBeNull();
      const [, acknowledge] = (webSocketService.submitAnswer as jest.Mock).mock.calls[0];
      act(() => acknowledge(true));
      expect(screen.getByTestId('waiting-for-next-question')).toBeVisible();

    });

    test('keeps the answer submitted after the replay (A4)', () => {
      // Socket.IO deserializes each launch into fresh question objects.
      launch('first-launch');
      expect(screen.getByTestId('waiting-for-next-question')).toBeVisible();
    });

    test('starts with an empty answer when the teacher launches a new quiz', () => {
      launch('second-launch');
      expect(screen.getByRole('button', { name: 'Répondre' })).toBeDisabled();
    });
  });
});
