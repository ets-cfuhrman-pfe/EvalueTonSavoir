import { randomBytes } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';
import { loginAsTeacher } from './helpers';

const firstQuestion = 'Two plus two is four.';
const secondQuestion = 'Three is even.';
const nextQuizQuestion = 'Ten is greater than two.';
const submittedMessages = {
    teacher: 'Réponse soumise ! En attente de la question suivante.',
    student: 'Réponse correcte',
};
type QuizPace = keyof typeof submittedMessages;
type TestRoom = { room: string; roomId: string };
type TestQuiz = { title: string; path: string };

const test = base.extend<{ liveQuiz: TestRoom & TestQuiz & {
    provisionRoom: () => Promise<TestRoom>;
    provisionQuiz: (question: string) => Promise<TestQuiz>;
} }>({
    liveQuiz: async ({ page }, use) => {
        const [loginResponse] = await Promise.all([
            page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/simple-auth/login'
                && response.request().method() === 'POST'),
            loginAsTeacher(page),
        ]);
        const api = `${new URL(loginResponse.url()).origin}/api`;
        const token = await page.evaluate(() => JSON.parse(localStorage.getItem('jwt') ?? '{}').token);
        expect(token, 'Teacher login stored an API token').toBeTruthy();
        const headers = { Authorization: `Bearer ${token}` };
        const suffix = () => randomBytes(4).toString('hex').toUpperCase();

        const folderResponse = await page.request.get(`${api}/folder/getUserFolders`, { headers });
        await expect(folderResponse).toBeOK();
        const { data: folders } = await folderResponse.json();
        expect(folders[0]?._id, 'The test teacher has a quiz folder').toBeTruthy();

        // Remove leftover idle rooms so launch-room auto-selection stays deterministic.
        const existingRooms = await page.request.get(`${api}/room/getUserRooms`, { headers });
        if (existingRooms.ok()) {
            const { data: rooms } = await existingRooms.json() as { data: { _id: string }[] };
            await Promise.all(
                (rooms ?? []).map((room) => page.request.delete(`${api}/room/delete/${room._id}`, { headers })),
            );
        }

        const quizIds: string[] = [];
        const roomIds: string[] = [];
        const provisionQuiz = async (question: string) => {
            const title = `Live quiz sync ${suffix()}`;
            const quizResponse = await page.request.post(`${api}/quiz/create`, {
                headers,
                data: { folderId: folders[0]._id, title, content: [`${question} {TRUE}`, `${secondQuestion} {FALSE}`] },
            });
            await expect(quizResponse).toBeOK();
            const { quizId } = await quizResponse.json();
            quizIds.push(quizId);
            return { title, path: `/teacher/manage-room/${quizId}` };
        };
        const provisionRoom = async () => {
            const room = `A4${suffix()}`;
            const roomResponse = await page.request.post(`${api}/room/create`, { headers, data: { title: room } });
            await expect(roomResponse).toBeOK();
            const { roomId } = await roomResponse.json() as { roomId: string };
            expect(roomId, `create room ${room} should return a roomId`).toBeTruthy();
            roomIds.push(roomId);
            return { room, roomId };
        };
        try {
            const [quiz, room] = await Promise.all([provisionQuiz(firstQuestion), provisionRoom()]);
            await use({ ...quiz, ...room, provisionRoom, provisionQuiz });
        } finally {
            const responses = await Promise.all([
                ...quizIds.map(quizId => page.request.delete(`${api}/quiz/delete/${quizId}`, { headers })),
                ...roomIds.map(roomId => page.request.delete(`${api}/room/delete/${roomId}`, { headers })),
            ]);
            for (const response of responses) {
                // A live quiz blocks room deletion; the test should end rooms first, but tolerate leftovers.
                if (response.status() === 409) continue;
                await expect(response).toBeOK();
            }
        }
    },
});

function trackSocketFrames(page: Page) {
    const frames: string[] = [];
    const connections: string[][] = [];
    page.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname === '/socket.io/') {
            const connection: string[] = [];
            connections.push(connection);
            socket.on('framereceived', ({ payload }) => {
                const frame = payload.toString();
                frames.push(frame);
                connection.push(frame);
            });
        }
    });
    return { frames, connections };
}

async function openRoom(page: Page, { path, roomId }: { path: string; roomId: string }, pace: QuizPace = 'teacher') {
    await page.goto(path);
    const roomSelect = page.getByLabel('Choisir une salle existante:');
    await roomSelect.selectOption(roomId);
    if (pace === 'student') await page.getByRole('radio', { name: /Rythme de l'étudiant/ }).check();
    await page.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
}

async function startRoom(page: Page, quiz: { path: string; room: string; roomId: string }, pace?: QuizPace) {
    const { connections } = trackSocketFrames(page);
    await openRoom(page, quiz, pace);
    const teacherConnection = () => connections.find(frames => frames.some(frame => frame.startsWith(`42["create-success","${quiz.room}"`)));
    await expect.poll(teacherConnection).toBeDefined();
    return teacherConnection()!;
}

async function requestStudentJoin(page: Page, room: string, name: string, roomId?: string) {
    const params = new URLSearchParams({ roomName: room });
    if (roomId) params.set('roomId', roomId);
    await page.goto(`/student/join-room?${params}`);
    await page.getByPlaceholder(/nom d.utilisateur/i).fill(name);
    await page.getByRole('button', { name: 'Rejoindre avec QR Code', exact: true }).click();
}

async function joinAsStudent(page: Page, room: string, name: string) {
    await requestStudentJoin(page, room, name);
    await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
}

async function endRoom(page: Page) {
    await page.getByRole('button', { name: 'Terminer le quiz', exact: true }).click();
    await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page).toHaveURL(/\/teacher\/dashboard$/);
}

async function switchRoom(page: Page, room: string, status?: string) {
    await page.getByTestId('room-select-display').click();
    await page.getByRole('option', { name: new RegExp(`^${room} ${status ?? ''}`) }).click();
}

for (const pace of ['teacher', 'student'] as const) {
    test(`late join preserves an earlier student’s answer in ${pace}-paced mode (A4)`, async ({ page, browser, baseURL, liveQuiz }) => {
        const firstStudent = await browser.newPage({ baseURL });
        const lateStudent = await browser.newPage({ baseURL });
        try {
            await startRoom(page, liveQuiz, pace);
            await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
            const { frames: firstStudentFrames } = trackSocketFrames(firstStudent);
            const launchFrames = () => firstStudentFrames.filter(frame =>
                frame.startsWith(`42["launch-${pace}-mode",`) || frame.startsWith('42["next-question",')
            );
            await joinAsStudent(firstStudent, liveQuiz.room, 'FirstStudent');
            await firstStudent.getByRole('button', { name: 'Vrai', exact: true }).click();
            await firstStudent.getByRole('button', { name: 'Répondre', exact: true }).click();
            const submitted = firstStudent.getByText(submittedMessages[pace], { exact: true });
            await expect(submitted).toBeVisible();
            await expect(page.getByText('1 / 1 ont répondu', { exact: true })).toBeVisible();
            const initialFrames = launchFrames();
            expect(initialFrames).toHaveLength(pace === 'teacher' ? 2 : 1);

            await joinAsStudent(lateStudent, liveQuiz.room, 'LateStudent');
            await expect(page.getByText('1 / 2 ont répondu', { exact: true })).toBeVisible();
            await expect(submitted).toBeVisible();
            await expect(firstStudent.getByRole('button', { name: 'Répondre', exact: true })).toBeHidden();
            expect(launchFrames(), 'Existing students receive no additional launch or question packets').toEqual(initialFrames);
            await endRoom(page);
        } finally {
            await Promise.all([firstStudent.close(), lateStudent.close()]);
        }
    });
}

test('teacher resumes the live room and sees answers submitted while away (A4)', async ({ page, browser, baseURL, liveQuiz }) => {
    const student = await browser.newPage({ baseURL });
    const teacher = await page.context().newPage();
    try {
        const teacherFrames = await startRoom(teacher, liveQuiz);
        const handshake = teacherFrames.find((frame) => frame.startsWith('40{'));
        expect(handshake, 'Socket.IO assigned the teacher a socket ID').toBeDefined();
        const { sid } = JSON.parse(handshake!.slice(2));

        const { frames: studentFrames } = trackSocketFrames(student);
        await joinAsStudent(student, liveQuiz.room, 'RemainingStudent');
        const activeStudent = /^1 \/ \d+ participants$/;
        await expect(teacher.getByText(activeStudent)).toBeVisible();
        await student.getByRole('button', { name: 'Vrai', exact: true }).click();
        await student.getByRole('button', { name: 'Répondre', exact: true }).click();
        await expect(teacher.getByText('1 / 1 ont répondu', { exact: true })).toBeVisible();
        await teacher.getByRole('button', { name: 'Suivante', exact: true }).click();
        await expect(student.getByText(secondQuestion, { exact: true })).toBeVisible();

        await teacher.close();
        await expect.poll(() => studentFrames).toContain(`42["user-disconnected","${sid}"]`);
        await student.getByRole('button', { name: 'Faux', exact: true }).click();
        await student.getByRole('button', { name: 'Répondre', exact: true }).click();
        await expect(student.getByText('Toutes les questions ont été répondues !', { exact: true })).toBeVisible();

        await page.reload();
        await switchRoom(page, liveQuiz.room, 'En cours');
        await expect(page).toHaveURL(new RegExp(`resumeRoom=${liveQuiz.roomId}`));
        await expect(page.getByText(activeStudent)).toBeVisible();
        await expect(page.getByText(secondQuestion, { exact: true })).toBeVisible();
        await expect(page.getByText('1 / 1 ont répondu', { exact: true })).toBeVisible();
        await expect(student.getByText('Toutes les questions ont été répondues !', { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Précédente', exact: true }).click();
        await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
        await expect(page.getByText('1 / 1 ont répondu', { exact: true })).toBeVisible();

        await endRoom(page);
        await expect.poll(() => studentFrames).toContain('42["end-quiz"]');
    } finally {
        await Promise.all([teacher.close(), student.close()]);
    }
});

test('teacher switches between two live rooms and waiting students enter the next quiz automatically', async ({ page, browser, baseURL, liveQuiz }) => {
    const [roomB, nextQuiz] = await Promise.all([
        liveQuiz.provisionRoom(),
        liveQuiz.provisionQuiz(nextQuizQuestion),
    ]);
    const studentA = await browser.newPage({ baseURL });
    const studentB = await browser.newPage({ baseURL });
    const waitingText = 'En attente que le professeur lance le questionnaire...';
    const chooseQuiz = async (quiz: TestQuiz) => {
        await page.locator('.quiz').filter({ hasText: quiz.title }).getByRole('button', { name: 'Démarrer le quiz' }).click();
        await expect(page.getByRole('heading', { name: quiz.title, exact: true })).toBeVisible();
    };
    const launchButton = () => page.getByRole('button', { name: 'Lancer le quiz', exact: true }).first();
    const roomRow = (room: string) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: room, exact: true }) }).first();
    try {
        await Promise.all([
            requestStudentJoin(studentA, liveQuiz.room, 'StudentA', liveQuiz.roomId),
            requestStudentJoin(studentB, roomB.room, 'StudentB'),
        ]);
        for (const student of [studentA, studentB]) await expect(student.getByText(waitingText)).toBeVisible();
        await page.reload();
        const navigation = page.locator('nav.navbar');
        const dashboardHeader = page.getByRole('region', { name: 'Tableau de bord', exact: true });
        await expect(navigation.getByTestId('room-select-display')).toBeVisible();
        await expect(dashboardHeader.getByRole('button', { name: 'Nouveau quiz' })).toBeVisible();
        await expect(dashboardHeader.getByRole('button', { name: 'Importer' })).toBeVisible();
        await expect(dashboardHeader.getByPlaceholder('Rechercher un quiz')).toBeVisible();
        await test.info().attach('Dashboard header layout', { body: await page.screenshot(), contentType: 'image/png' });
        await dashboardHeader.getByPlaceholder('Rechercher un quiz').fill(liveQuiz.title);
        await expect(page.locator('.quiz').filter({ hasText: liveQuiz.title })).toBeVisible();
        await dashboardHeader.getByPlaceholder('Rechercher un quiz').fill('');
        await expect(roomRow(liveQuiz.room)).toContainText('1 en salle d’attente');

        await switchRoom(page, liveQuiz.room);
        await chooseQuiz(liveQuiz);
        await launchButton().click();
        await expect(studentA.getByText(firstQuestion, { exact: true })).toBeVisible();
        await studentA.getByRole('button', { name: 'Vrai', exact: true }).click();
        await studentA.getByRole('button', { name: 'Répondre', exact: true }).click();
        await expect(studentA.getByText(submittedMessages.teacher)).toBeVisible();
        await expect(studentB.getByText(waitingText)).toBeVisible();

        await page.getByRole('button', { name: 'Tableau de bord', exact: true }).click();
        await expect(roomRow(liveQuiz.room)).toContainText(liveQuiz.title);
        await expect(roomRow(liveQuiz.room)).toContainText('1 participant');
        // The header still points at A. Clicking another quiz must open its launch options.
        await expect(page.getByTestId('room-select-display')).toHaveText(liveQuiz.room);
        await chooseQuiz(nextQuiz);
        const launchRoom = page.getByLabel('Choisir une salle existante:');
        await expect(launchRoom.getByRole('option', { name: `${liveQuiz.room} (quiz en cours)`, exact: true })).toBeDisabled();
        // Prefer an idle room automatically, then pin room B so student B receives the launch.
        await expect(launchRoom).not.toHaveValue(liveQuiz.roomId);
        await launchRoom.selectOption(roomB.roomId);
        await expect(launchRoom).toHaveValue(roomB.roomId);
        await launchButton().click();
        await expect(studentB.getByText(nextQuizQuestion, { exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Tableau de bord', exact: true }).click();
        await expect(roomRow(roomB.room)).toContainText('En cours');
        const rejoin = roomRow(liveQuiz.room).getByRole('button', { name: liveQuiz.room, exact: true });
        await expect(rejoin.getByText(liveQuiz.room, { exact: true })).toHaveCSS('text-decoration-line', 'underline');
        await expect(rejoin.locator('svg[aria-hidden="true"]')).toBeVisible();
        await rejoin.hover();
        await expect(page.getByRole('tooltip')).toHaveText('Rejoindre le quiz en cours');
        await rejoin.click();
        await expect(page).toHaveURL(new RegExp(`resumeRoom=${liveQuiz.roomId}`));
        await expect(page.getByText('1 / 1 ont répondu')).toBeVisible();

        await endRoom(page);
        await expect(studentA.getByText(waitingText)).toBeVisible();
        await expect(studentB.getByText(nextQuizQuestion, { exact: true })).toBeVisible();
        await expect(roomRow(roomB.room)).toContainText('En cours');
        await expect(roomRow(liveQuiz.room)).toContainText('1 en salle d’attente');

        await switchRoom(page, liveQuiz.room);
        await chooseQuiz(nextQuiz);
        await launchButton().click();
        await expect(studentA.getByText(nextQuizQuestion, { exact: true })).toBeVisible();
        await expect(studentA.getByRole('button', { name: 'Répondre', exact: true })).toBeDisabled();
        await expect(studentB.getByText(nextQuizQuestion, { exact: true })).toBeVisible();

        await page.getByRole('button', { name: 'Tableau de bord', exact: true }).click();
        await expect(roomRow(liveQuiz.room)).toContainText('En cours');
        await expect(roomRow(roomB.room)).toContainText('En cours');
        await chooseQuiz(liveQuiz);
        await launchButton().click();
        const confirmation = page.getByRole('dialog');
        await expect(confirmation).toContainText('Remplacer le quiz en cours ?');
        await expect(confirmation).toContainText(nextQuiz.title);
        await expect(confirmation).toContainText(liveQuiz.room);
        await confirmation.getByRole('button', { name: 'Annuler' }).click();
        await expect(studentA.getByText(nextQuizQuestion, { exact: true })).toBeVisible();

        await launchButton().click();
        await confirmation.getByRole('button', { name: 'Confirmer' }).click();
        await expect(studentA.getByText(firstQuestion, { exact: true })).toBeVisible();
        await expect(studentB.getByText(nextQuizQuestion, { exact: true })).toBeVisible();
        await endRoom(page);
        await expect(roomRow(roomB.room)).toContainText('En cours');
        await switchRoom(page, roomB.room);
        await endRoom(page);
    } finally {
        await Promise.all([studentA.close(), studentB.close()]);
    }
});
