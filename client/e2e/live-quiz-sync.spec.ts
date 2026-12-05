import { randomBytes } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';
import { loginAsTeacher } from './helpers';

const firstQuestion = 'Two plus two is four.';
const secondQuestion = 'Three is even.';
const submittedMessages = {
    teacher: 'Réponse soumise ! En attente de la question suivante.',
    student: 'Réponse correcte',
};
type QuizPace = keyof typeof submittedMessages;

const test = base.extend<{ liveQuiz: { path: string; room: string; roomId: string } }>({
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
        const suffix = randomBytes(4).toString('hex').toUpperCase();
        const room = `A4${suffix}`;

        const folderResponse = await page.request.get(`${api}/folder/getUserFolders`, { headers });
        await expect(folderResponse).toBeOK();
        const { data: folders } = await folderResponse.json();
        expect(folders[0]?._id, 'The test teacher has a quiz folder').toBeTruthy();

        const quizResponse = await page.request.post(`${api}/quiz/create`, {
            headers,
            data: {
                folderId: folders[0]._id,
                title: `Live quiz sync ${suffix}`,
                content: [`${firstQuestion} {TRUE}`, `${secondQuestion} {FALSE}`],
            },
        });
        await expect(quizResponse).toBeOK();
        const { quizId } = await quizResponse.json();

        let roomId: string | undefined;
        try {
            const roomResponse = await page.request.post(`${api}/room/create`, { headers, data: { title: room } });
            await expect(roomResponse).toBeOK();
            const roomList = await page.request.get(`${api}/room/getUserRooms`, { headers });
            await expect(roomList).toBeOK();
            const { data: rooms } = await roomList.json() as { data: { _id: string; title: string }[] };
            const createdRoom = rooms.find(candidate => candidate.title === room);
            if (!createdRoom) throw new Error(`Created room ${room} is missing from the teacher's room list`);
            roomId = createdRoom._id;
            await use({ path: `/teacher/manage-room/${quizId}`, room, roomId });
        } finally {
            const responses = await Promise.all([
                page.request.delete(`${api}/quiz/delete/${quizId}`, { headers }),
                ...(roomId ? [page.request.delete(`${api}/room/delete/${roomId}`, { headers })] : []),
            ]);
            for (const response of responses) await expect(response).toBeOK();
        }
    },
});

function receivedSocketFrames(page: Page) {
    const frames: string[] = [];
    page.on('websocket', (socket) => {
        if (new URL(socket.url()).pathname === '/socket.io/') {
            socket.on('framereceived', ({ payload }) => frames.push(payload.toString()));
        }
    });
    return frames;
}

async function openRoom(page: Page, { path, roomId }: { path: string; roomId: string }, pace: QuizPace = 'teacher') {
    await page.goto(path);
    const roomSelect = page.getByLabel('Choisir une salle existante:');
    await roomSelect.selectOption(roomId);
    if (pace === 'student') await page.getByRole('radio', { name: /Rythme de l'étudiant/ }).check();
    await page.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
}

async function startRoom(page: Page, quiz: { path: string; room: string; roomId: string }, pace?: QuizPace) {
    const frames = receivedSocketFrames(page);
    await openRoom(page, quiz, pace);
    await expect.poll(() => frames).toContain(`42["create-success","${quiz.room}"]`);
    return frames;
}

async function joinAsStudent(page: Page, room: string, name: string) {
    await page.goto(`/student/join-room?roomName=${room}`);
    await page.getByPlaceholder(/nom d.utilisateur/i).fill(name);
    await page.getByRole('button', { name: 'Rejoindre avec QR Code', exact: true }).click();
    await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
}

async function endRoom(page: Page) {
    await page.getByRole('button', { name: 'Terminer le quiz', exact: true }).click();
    await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page).toHaveURL(/\/teacher\/dashboard$/);
}

for (const pace of ['teacher', 'student'] as const) {
    test(`late join preserves an earlier student’s answer in ${pace}-paced mode (A4)`, async ({ page, browser, baseURL, liveQuiz }) => {
        const firstStudent = await browser.newPage({ baseURL });
        const lateStudent = await browser.newPage({ baseURL });
        try {
            await startRoom(page, liveQuiz, pace);
            await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
            const firstStudentFrames = receivedSocketFrames(firstStudent);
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

        const studentFrames = receivedSocketFrames(student);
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

        await openRoom(page, liveQuiz);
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
