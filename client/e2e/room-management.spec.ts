import { randomBytes } from 'node:crypto';
import { expect, test as base, type Page } from '@playwright/test';
import {
    confirmQuizReplacementIfNeeded,
    createRoomFromDashboard,
    expandRoomsSection,
    joinStudentToRoom,
    loginAsTeacher,
    questionCounter,
    roomSidebarRow,
    selectRoomInHeader,
    wipeUserRooms,
    TIMEOUTS,
} from './helpers';

type ApiRoom = { room: string; roomId: string };
type RoomApi = {
    api: string;
    headers: { Authorization: string };
    provisionRoom: (prefix?: string) => Promise<ApiRoom>;
    provisionQuiz: (titleSuffix?: string) => Promise<{ title: string; quizId: string; path: string }>;
    cleanup: () => Promise<void>;
};

const suffix = () => randomBytes(3).toString('hex').toUpperCase();

const test = base.extend<{ roomApi: RoomApi }>({
    roomApi: async ({ page }, use) => {
        const [loginResponse] = await Promise.all([
            page.waitForResponse(
                (response) =>
                    new URL(response.url()).pathname === '/api/auth/simple-auth/login' &&
                    response.request().method() === 'POST',
            ),
            loginAsTeacher(page),
        ]);
        const api = `${new URL(loginResponse.url()).origin}/api`;
        const token = await page.evaluate(() => JSON.parse(localStorage.getItem('jwt') ?? '{}').token);
        expect(token, 'Teacher login stored an API token').toBeTruthy();
        const headers = { Authorization: `Bearer ${token}` };

        const folderResponse = await page.request.get(`${api}/folder/getUserFolders`, { headers });
        await expect(folderResponse).toBeOK();
        const { data: folders } = await folderResponse.json();
        expect(folders[0]?._id, 'The test teacher has a quiz folder').toBeTruthy();

        // Keep a single shared TEST room for setup workflows; wipe other leftovers/duplicates.
        await wipeUserRooms(page, api, headers, ['TEST']);

        const quizIds: string[] = [];
        const roomIds: string[] = [];

        const provisionQuiz = async (titleSuffix = suffix()) => {
            const title = `Room mgmt quiz ${titleSuffix}`;
            const quizResponse = await page.request.post(`${api}/quiz/create`, {
                headers,
                data: {
                    folderId: folders[0]._id,
                    title,
                    content: ['Paris is in France. {TRUE}', 'Two is odd. {FALSE}'],
                },
            });
            await expect(quizResponse).toBeOK();
            const { quizId } = await quizResponse.json();
            quizIds.push(quizId);
            return { title, quizId, path: `/teacher/manage-room/${quizId}` };
        };

        const provisionRoom = async (prefix = 'RM') => {
            const room = `${prefix}${suffix()}`;
            const roomResponse = await page.request.post(`${api}/room/create`, {
                headers,
                data: { title: room },
            });
            await expect(roomResponse).toBeOK();
            const body = await roomResponse.json() as { roomId?: string };
            expect(body.roomId, `create should return roomId for ${room}`).toBeTruthy();
            roomIds.push(body.roomId!);
            return { room, roomId: body.roomId! };
        };

        const cleanup = async () => {
            await Promise.all([
                ...quizIds.map((quizId) => page.request.delete(`${api}/quiz/delete/${quizId}`, { headers })),
                ...roomIds.map((roomId) => page.request.delete(`${api}/room/delete/${roomId}`, { headers })),
            ]);
        };

        try {
            await use({ api, headers, provisionRoom, provisionQuiz, cleanup });
        } finally {
            await cleanup();
        }
    },
});

async function openDashboard(page: Page) {
    await page.goto('/teacher/dashboard');
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: /tableau de bord/i })).toBeVisible({
        timeout: TIMEOUTS.DASHBOARD_HEADER,
    });
}

async function launchQuizInRoom(page: Page, quizPath: string, roomId: string) {
    await page.goto(quizPath);
    await page.getByLabel('Choisir une salle existante:').selectOption(roomId);
    await page.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
    await confirmQuizReplacementIfNeeded(page);
    await expect(questionCounter(page)).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
}

async function endLiveQuiz(page: Page) {
    await page.getByRole('button', { name: 'Terminer le quiz', exact: true }).click();
    await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page).toHaveURL(/\/teacher\/dashboard$/);
}

test.describe('Room management', () => {
    test('create returns roomId and header selection persists across reload', async ({ page, roomApi }) => {
        test.setTimeout(TIMEOUTS.QUIZ_CREATE_WORKFLOW);

        const [firstRoom, secondRoom] = await Promise.all([
            roomApi.provisionRoom('HDR1'),
            roomApi.provisionRoom('HDR2'),
        ]);
        await openDashboard(page);
        await expect(page.getByTestId('room-select-display')).toBeVisible();

        // Select a different room first so onChange definitely fires for the target room.
        await selectRoomInHeader(page, firstRoom.room);
        await selectRoomInHeader(page, secondRoom.room);
        expect(await page.evaluate(() => localStorage.getItem('selectedRoomId'))).toBe(secondRoom.roomId);

        await page.reload();
        await page.waitForLoadState('networkidle');
        await expect(page.getByTestId('room-select-display')).toBeVisible();
        await expect(page.getByTestId('room-select-display')).toContainText(secondRoom.room);
        expect(await page.evaluate(() => localStorage.getItem('selectedRoomId'))).toBe(secondRoom.roomId);
    });

    test('dashboard can create, rename, and delete a room', async ({ page, roomApi }) => {
        test.setTimeout(TIMEOUTS.QUIZ_CREATE_WORKFLOW);
        const original = `UI${suffix()}`;
        const renamed = `RN${suffix()}`;

        await openDashboard(page);
        await createRoomFromDashboard(page, original);
        await expandRoomsSection(page);

        const row = await roomSidebarRow(page, original);
        await expect(row).toBeVisible();

        await selectRoomInHeader(page, original);
        await expect(page.getByTestId('room-select-display')).toContainText(original);

        await row.getByRole('button', { name: 'modifier' }).click();
        // Edit mode replaces the room title button, so query the input from the page.
        const renameInput = page.getByPlaceholder('Titre de la salle');
        await expect(renameInput).toBeVisible();
        await renameInput.fill(renamed);
        await page.getByRole('button', { name: 'sauvegarder' }).click();
        await page.waitForTimeout(TIMEOUTS.ACTION_SETTLE);

        await expect(await roomSidebarRow(page, renamed)).toBeVisible();
        await selectRoomInHeader(page, renamed);

        const renamedRow = await roomSidebarRow(page, renamed);
        page.once('dialog', (dialog) => dialog.accept());
        await renamedRow.getByRole('button', { name: 'supprimer' }).click();
        await page.waitForTimeout(TIMEOUTS.ACTION_SETTLE);

        await expect(page.getByRole('button', { name: renamed, exact: true })).toHaveCount(0);

        // Keep roomApi cleanup from deleting an already-deleted room.
        const leftover = await page.request.get(`${roomApi.api}/room/getUserRooms`, {
            headers: roomApi.headers,
        });
        await expect(leftover).toBeOK();
    });

    test('duplicate room title is rejected by the API', async ({ page, roomApi }) => {
        const { room } = await roomApi.provisionRoom('DUP');
        const duplicate = await page.request.post(`${roomApi.api}/room/create`, {
            headers: roomApi.headers,
            data: { title: room },
        });
        expect(duplicate.status()).toBe(409);
        const body = await duplicate.json();
        expect(body.message || body.error).toMatch(/existe déjà/i);
    });

    test('invalid room id returns 404 instead of crashing', async ({ page, roomApi }) => {
        const response = await page.request.delete(`${roomApi.api}/room/delete/not-a-valid-id`, {
            headers: roomApi.headers,
        });
        expect(response.status()).toBe(404);
        const body = await response.json();
        expect(body.message).toBeTruthy();
    });

    test('active quiz blocks room deletion and surviving room keeps waiting students', async ({
        page,
        browser,
        baseURL,
        roomApi,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_LAUNCH_WORKFLOW);

        const [activeRoom, idleRoom, quiz] = await Promise.all([
            roomApi.provisionRoom('LIVE'),
            roomApi.provisionRoom('IDLE'),
            roomApi.provisionQuiz(),
        ]);

        const waitingStudent = await browser.newPage({ baseURL });
        const activeStudent = await browser.newPage({ baseURL });
        try {
            await waitingStudent.goto(
                `/student/join-room?roomName=${idleRoom.room}&roomId=${idleRoom.roomId}`,
            );
            await waitingStudent.getByPlaceholder(/nom d.utilisateur/i).fill('WaitingStudent');
            await waitingStudent.getByRole('button', { name: 'Rejoindre avec QR Code', exact: true }).click();
            await expect(
                waitingStudent.getByText('En attente que le professeur lance le questionnaire...'),
            ).toBeVisible();

            await launchQuizInRoom(page, quiz.path, activeRoom.roomId);
            await activeStudent.goto(
                `/student/join-room?roomName=${activeRoom.room}&roomId=${activeRoom.roomId}`,
            );
            await activeStudent.getByPlaceholder(/nom d.utilisateur/i).fill('ActiveStudent');
            await activeStudent.getByRole('button', { name: 'Rejoindre avec QR Code', exact: true }).click();
            await expect(activeStudent.getByText('Paris is in France.', { exact: true })).toBeVisible();

            await page.getByRole('button', { name: 'Tableau de bord', exact: true }).click();
            await expect(page).toHaveURL(/\/teacher\/dashboard/);
            await expect(page.getByTestId('room-select-display')).toBeVisible({
                timeout: TIMEOUTS.DASHBOARD_HEADER,
            });
            await expandRoomsSection(page);

            const liveRow = await roomSidebarRow(page, activeRoom.room);
            await expect(liveRow).toContainText('En cours');
            await expect(liveRow.getByRole('button', { name: 'supprimer' })).toBeDisabled();

            const blocked = await page.request.delete(
                `${roomApi.api}/room/delete/${activeRoom.roomId}`,
                { headers: roomApi.headers },
            );
            expect(blocked.status()).toBe(409);

            const idleRow = await roomSidebarRow(page, idleRoom.room);
            await expect(idleRow).toContainText('1 en salle d’attente');
            await expect(
                waitingStudent.getByText('En attente que le professeur lance le questionnaire...'),
            ).toBeVisible();

            // Header selection of a live room navigates into that quiz; idle rooms stay on dashboard.
            await selectRoomInHeader(page, idleRoom.room);
            await expect(page).toHaveURL(/\/teacher\/dashboard/);
            await expect(page.getByTestId('room-select-display')).toContainText(idleRoom.room);

            // Resume the live quiz from the sidebar and finish it so cleanup can delete the room.
            await (await roomSidebarRow(page, activeRoom.room))
                .getByRole('button', { name: activeRoom.room, exact: true })
                .click();
            await expect(page).toHaveURL(new RegExp(`resumeRoom=${activeRoom.roomId}`));
            await expect(page.getByText('Paris is in France.', { exact: true })).toBeVisible();
            await endLiveQuiz(page);
        } finally {
            await Promise.all([waitingStudent.close(), activeStudent.close()]);
        }
    });

    test('join by name fails when duplicate titles exist, roomId join still works', async ({
        page,
        browser,
        baseURL,
        roomApi,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_CREATE_WORKFLOW);

        const first = await roomApi.provisionRoom('DUPN');
        // API rejects duplicate titles; seed a colliding document so join-by-name hits the ambiguity path.
        const ownerResponse = await page.request.get(`${roomApi.api}/room/getUserRooms`, {
            headers: roomApi.headers,
        });
        await expect(ownerResponse).toBeOK();
        const { data: rooms } = await ownerResponse.json() as { data: { _id: string; title: string; userId: string }[] };
        const ownerRoom = rooms.find((room) => room._id === first.roomId);
        expect(ownerRoom?.userId).toBeTruthy();

        const { execFileSync } = await import('node:child_process');
        const mongoOutput = execFileSync(
            'docker',
            [
                'exec',
                'mongo',
                'mongosh',
                'evaluetonsavoir',
                '--quiet',
                '--eval',
                `const r = db.rooms.insertOne({ title: '${first.room}', userId: '${ownerRoom!.userId}', created_at: new Date() }); print(r.insertedId);`,
            ],
            { encoding: 'utf8' },
        ).trim();
        const seededId = (mongoOutput.match(/[a-f0-9]{24}/i) || [])[0];
        expect(seededId, `Unexpected mongosh insert output: ${mongoOutput}`).toBeTruthy();

        const ambiguousStudent = await browser.newPage({ baseURL });
        const preciseStudent = await browser.newPage({ baseURL });
        try {
            await ambiguousStudent.goto(`/student/join-room?roomName=${encodeURIComponent(first.room)}`);
            await ambiguousStudent.getByPlaceholder(/nom d.utilisateur/i).fill('Ambiguous');
            await ambiguousStudent.getByRole('button', { name: 'Rejoindre avec QR Code', exact: true }).click();
            await expect(ambiguousStudent.getByText(/Plusieurs salles portent ce nom/i)).toBeVisible({
                timeout: TIMEOUTS.ELEMENT_VISIBLE,
            });

            await joinStudentToRoom(preciseStudent, first.room, 'PreciseStudent', first.roomId);
            await expect(
                preciseStudent.getByText('En attente que le professeur lance le questionnaire...'),
            ).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
        } finally {
            await page.request.delete(`${roomApi.api}/room/delete/${seededId}`, {
                headers: roomApi.headers,
            });
            await Promise.all([ambiguousStudent.close(), preciseStudent.close()]);
        }
    });

    test('waiting students in one room stay isolated when another room goes live', async ({
        page,
        browser,
        baseURL,
        roomApi,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_LAUNCH_WORKFLOW);

        const [waitingRoom, liveRoom, quiz] = await Promise.all([
            roomApi.provisionRoom('WAIT'),
            roomApi.provisionRoom('GO'),
            roomApi.provisionQuiz('ISOLATE'),
        ]);

        const waitingStudent = await browser.newPage({ baseURL });
        const liveStudent = await browser.newPage({ baseURL });
        try {
            await joinStudentToRoom(waitingStudent, waitingRoom.room, 'LobbyStudent', waitingRoom.roomId);
            await expect(
                waitingStudent.getByText('En attente que le professeur lance le questionnaire...'),
            ).toBeVisible();

            await launchQuizInRoom(page, quiz.path, liveRoom.roomId);
            await joinStudentToRoom(liveStudent, liveRoom.room, 'LiveStudent', liveRoom.roomId);
            await expect(liveStudent.getByText('Paris is in France.', { exact: true })).toBeVisible();
            await expect(page.getByText(/1 \/ \d+ participants/)).toBeVisible();

            // Lobby student must remain waiting and never receive the other room's question.
            await expect(
                waitingStudent.getByText('En attente que le professeur lance le questionnaire...'),
            ).toBeVisible();
            await expect(waitingStudent.getByText('Paris is in France.', { exact: true })).toHaveCount(0);

            await endLiveQuiz(page);
        } finally {
            await Promise.all([waitingStudent.close(), liveStudent.close()]);
        }
    });

    test('replacing a live quiz moves the room to the new quiz and clears prior answers', async ({
        page,
        browser,
        baseURL,
        roomApi,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_LAUNCH_WORKFLOW);

        const [room, firstQuiz, secondQuiz] = await Promise.all([
            roomApi.provisionRoom('SWAP'),
            roomApi.provisionQuiz('FIRST'),
            roomApi.provisionQuiz('SECOND'),
        ]);

        const student = await browser.newPage({ baseURL });
        try {
            await launchQuizInRoom(page, firstQuiz.path, room.roomId);
            await joinStudentToRoom(student, room.room, 'SwapStudent', room.roomId);
            await expect(student.getByText('Paris is in France.', { exact: true })).toBeVisible();
            await student.getByRole('button', { name: 'Vrai', exact: true }).click();
            await student.getByRole('button', { name: 'Répondre', exact: true }).click();
            await expect(page.getByText('1 / 1 ont répondu', { exact: true })).toBeVisible();

            await page.goto(secondQuiz.path);
            const roomSelect = page.getByLabel('Choisir une salle existante:');
            await roomSelect.selectOption(room.roomId);
            await expect(roomSelect.locator(`option[value="${room.roomId}"]`)).toContainText(/quiz en cours/i);
            await expect(page.getByText('Toutes les salles ont un quiz en cours.')).toBeVisible();
            await page.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
            await page.getByRole('button', { name: 'Confirmer', exact: true }).click();
            await expect(questionCounter(page)).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
            await expect(page.getByText('Paris is in France.', { exact: true })).toBeVisible();
            await expect(page.getByText('0 / 1 ont répondu', { exact: true })).toBeVisible({
                timeout: TIMEOUTS.ELEMENT_VISIBLE,
            });

            await endLiveQuiz(page);
        } finally {
            await student.close();
        }
    });

    test('ending a quiz frees the room so it can be deleted', async ({ page, roomApi }) => {
        test.setTimeout(TIMEOUTS.QUIZ_LAUNCH_WORKFLOW);

        const [room, quiz] = await Promise.all([
            roomApi.provisionRoom('FREE'),
            roomApi.provisionQuiz('FREE'),
        ]);

        await launchQuizInRoom(page, quiz.path, room.roomId);
        const blocked = await page.request.delete(`${roomApi.api}/room/delete/${room.roomId}`, {
            headers: roomApi.headers,
        });
        expect(blocked.status()).toBe(409);

        await endLiveQuiz(page);
        const deleted = await page.request.delete(`${roomApi.api}/room/delete/${room.roomId}`, {
            headers: roomApi.headers,
        });
        await expect(deleted).toBeOK();

        await openDashboard(page);
        await expandRoomsSection(page);
        await expect(page.getByRole('button', { name: room.room, exact: true })).toHaveCount(0);
    });

    test('switching rooms from the header while searching filters the right quiz set', async ({
        page,
        roomApi,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_CREATE_WORKFLOW);

        const [roomA, roomB, quiz] = await Promise.all([
            roomApi.provisionRoom('SRCHA'),
            roomApi.provisionRoom('SRCHB'),
            roomApi.provisionQuiz('FILTER'),
        ]);

        await openDashboard(page);
        await selectRoomInHeader(page, roomA.room);

        const search = page.getByPlaceholder('Rechercher un quiz');
        await search.fill(quiz.title);
        await expect(page.locator('.quiz').filter({ hasText: quiz.title })).toBeVisible();
        await expect(page.locator('.quiz').filter({ hasText: 'Room mgmt quiz' })).toHaveCount(1);

        await selectRoomInHeader(page, roomB.room);
        await expect(page.getByTestId('room-select-display')).toContainText(roomB.room);
        await expect(search).toHaveValue(quiz.title);
        await expect(page.locator('.quiz').filter({ hasText: quiz.title })).toBeVisible();

        await search.fill('___no-match___');
        await expect(page.locator('.quiz').filter({ hasText: quiz.title })).toHaveCount(0);
        await search.fill('');
        await expect(page.locator('.quiz').filter({ hasText: quiz.title })).toBeVisible();
    });
});
