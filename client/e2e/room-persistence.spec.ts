import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
    confirmQuizReplacementIfNeeded,
    getTeacherApiContext,
    joinStudentToRoom,
    loginAsTeacher,
    questionCounter,
    selectRoomOnLaunchPage,
    wipeUserRooms,
    STUDENT_COUNT,
    TIMEOUTS,
    STAGGER,
} from './helpers';

const suffix = () => randomBytes(3).toString('hex').toUpperCase();

async function provisionLiveSession(teacherPage: import('@playwright/test').Page) {
    await loginAsTeacher(teacherPage);
    const { api, headers } = await getTeacherApiContext(teacherPage);
    await wipeUserRooms(teacherPage, api, headers);

    const folderResponse = await teacherPage.request.get(`${api}/folder/getUserFolders`, { headers });
    await expect(folderResponse).toBeOK();
    const { data: folders } = await folderResponse.json();
    expect(folders[0]?._id).toBeTruthy();

    const quizTitle = `Persist quiz ${suffix()}`;
    const roomName = `RP${suffix()}`;
    const [quizResponse, roomResponse] = await Promise.all([
        teacherPage.request.post(`${api}/quiz/create`, {
            headers,
            data: {
                folderId: folders[0]._id,
                title: quizTitle,
                content: ['Two plus two is four. {TRUE}', 'Three is even. {FALSE}'],
            },
        }),
        teacherPage.request.post(`${api}/room/create`, {
            headers,
            data: { title: roomName },
        }),
    ]);
    await expect(quizResponse).toBeOK();
    await expect(roomResponse).toBeOK();
    const { quizId } = await quizResponse.json();
    const { roomId } = await roomResponse.json() as { roomId: string };

    await teacherPage.goto(`/teacher/manage-room/${quizId}`);
    await teacherPage.waitForLoadState('networkidle');
    await selectRoomOnLaunchPage(teacherPage, roomId);
    await teacherPage.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
    await confirmQuizReplacementIfNeeded(teacherPage);
    await expect(questionCounter(teacherPage)).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });

    return { api, headers, quizId, roomId, roomName };
}

test.describe('Room Persistence', () => {
    test('Room stays persistent while students answer questions', async ({ browser }) => {
        test.setTimeout(TIMEOUTS.PERSISTENCE_WORKFLOW);

        const teacherContext = await browser.newContext();
        const teacherPage = await teacherContext.newPage();
        teacherPage.on('dialog', async (dialog) => {
            await dialog.accept();
        });

        const studentContexts = [];
        const studentPages = [];
        const studentNames = Array.from({ length: STUDENT_COUNT }, (_, i) => `Student${i + 1}`);

        for (let i = 0; i < STUDENT_COUNT; i++) {
            const context = await browser.newContext();
            const page = await context.newPage();
            studentContexts.push(context);
            studentPages.push(page);
            page.on('dialog', async (dialog) => {
                await dialog.accept();
            });
        }

        let session: Awaited<ReturnType<typeof provisionLiveSession>> | undefined;

        try {
            session = await provisionLiveSession(teacherPage);

            await Promise.all(
                studentPages.map(async (page, index) => {
                    await joinStudentToRoom(page, session!.roomName, studentNames[index], session!.roomId);
                    await expect(page.getByText('Two plus two is four.', { exact: true })).toBeVisible({
                        timeout: TIMEOUTS.ELEMENT_VISIBLE,
                    });
                }),
            );

            expect(teacherPage.url()).toContain('manage-room');
            for (const page of studentPages) {
                expect(page.url()).not.toMatch(/erreur/i);
            }

            const counterText = await questionCounter(teacherPage).textContent();
            const totalQuestions = Number.parseInt((counterText || '0 / 1').split('/')[1].trim(), 10);
            expect(totalQuestions).toBeGreaterThan(0);

            for (let q = 1; q <= totalQuestions; q++) {
                await teacherPage.waitForTimeout(TIMEOUTS.QUESTION_TRANSITION);
                expect(teacherPage.url()).toContain('manage-room');

                for (let i = 0; i < studentPages.length; i++) {
                    const disconnected = await studentPages[i]
                        .locator('text=/déconnecté|connexion perdue/i')
                        .isVisible({ timeout: 500 })
                        .catch(() => false);
                    expect(disconnected, `${studentNames[i]} disconnected on Q${q}`).toBeFalsy();
                }

                await Promise.all(
                    studentPages.map(async (page, index) => {
                        await page.waitForTimeout(STAGGER.ANSWER_BASE + index * STAGGER.ANSWER_STEP_SLOW);
                        const answerButtons = page.getByRole('button', { name: /vrai|faux/i });
                        await expect(answerButtons.first()).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
                        await answerButtons.first().click();
                        const submitButton = page.getByRole('button', { name: /r[ée]pondre/i }).first();
                        if (await submitButton.isVisible({ timeout: TIMEOUTS.SELECTION_REGISTER }).catch(() => false)) {
                            await submitButton.click();
                        }
                    }),
                );

                if (q < totalQuestions) {
                    await teacherPage.getByRole('button', { name: /suivante/i }).first().click();
                    await teacherPage.waitForTimeout(TIMEOUTS.QUESTION_ADVANCE);
                }
            }

            expect(teacherPage.url()).toContain('manage-room');
            await teacherPage.getByRole('button', { name: /terminer/i }).first().click();
            const confirmButton = teacherPage.getByRole('button', { name: /confirmer/i });
            if (await confirmButton.isVisible({ timeout: TIMEOUTS.ACTION_SETTLE }).catch(() => false)) {
                await confirmButton.click();
            }
            await expect(teacherPage).toHaveURL(/\/teacher\/dashboard/, { timeout: TIMEOUTS.QUIZ_RESULTS });
        } finally {
            if (session) {
                await Promise.all([
                    teacherPage.request.delete(`${session.api}/quiz/delete/${session.quizId}`, {
                        headers: session.headers,
                    }),
                    teacherPage.request.delete(`${session.api}/room/delete/${session.roomId}`, {
                        headers: session.headers,
                    }),
                ]);
            }
            await teacherContext.close();
            for (const context of studentContexts) {
                await context.close();
            }
        }
    });

    test('Room persists even with delayed student responses', async ({ browser }) => {
        test.setTimeout(TIMEOUTS.DELAYED_PERSISTENCE_WORKFLOW);

        const teacherContext = await browser.newContext();
        const teacherPage = await teacherContext.newPage();
        teacherPage.on('dialog', async (dialog) => {
            await dialog.accept();
        });

        const studentContexts = [];
        const studentPages = [];
        const studentNames = Array.from({ length: STUDENT_COUNT }, (_, i) => `SlowStudent${i + 1}`);

        for (let i = 0; i < STUDENT_COUNT; i++) {
            const context = await browser.newContext();
            const page = await context.newPage();
            studentContexts.push(context);
            studentPages.push(page);
            page.on('dialog', async (dialog) => {
                await dialog.accept();
            });
        }

        let session: Awaited<ReturnType<typeof provisionLiveSession>> | undefined;

        try {
            session = await provisionLiveSession(teacherPage);

            for (let i = 0; i < studentPages.length; i++) {
                await studentPages[i].waitForTimeout(STAGGER.JOIN_STEP * i);
                await joinStudentToRoom(studentPages[i], session.roomName, studentNames[i], session.roomId);
                await expect(
                    studentPages[i].getByText('Two plus two is four.', { exact: true }),
                ).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
                expect(teacherPage.url()).toContain('manage-room');
            }

            const counterText = await questionCounter(teacherPage).textContent();
            const totalQuestions = Number.parseInt((counterText || '0 / 1').split('/')[1].trim(), 10) || 1;

            for (let q = 1; q <= totalQuestions; q++) {
                await teacherPage.waitForTimeout(TIMEOUTS.QUESTION_TRANSITION);

                for (let i = 0; i < studentPages.length; i++) {
                    await studentPages[i].waitForTimeout(STAGGER.SLOW_ANSWER_BASE + i * STAGGER.SLOW_ANSWER_STEP);
                    const answerButtons = studentPages[i].getByRole('button', { name: /vrai|faux/i });
                    await expect(answerButtons.first()).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
                    await answerButtons.first().click();
                    const submitButton = studentPages[i].getByRole('button', { name: /r[ée]pondre/i }).first();
                    if (await submitButton.isVisible({ timeout: TIMEOUTS.SELECTION_REGISTER }).catch(() => false)) {
                        await submitButton.click();
                    }
                    expect(teacherPage.url()).toContain('manage-room');
                }

                if (q < totalQuestions) {
                    await teacherPage.getByRole('button', { name: /suivante/i }).first().click();
                    await teacherPage.waitForTimeout(TIMEOUTS.QUESTION_ADVANCE);
                }
            }

            await teacherPage.getByRole('button', { name: /terminer/i }).first().click();
            const confirmButton = teacherPage.getByRole('button', { name: /confirmer/i });
            if (await confirmButton.isVisible({ timeout: TIMEOUTS.ACTION_SETTLE }).catch(() => false)) {
                await confirmButton.click();
            }
            await expect(teacherPage).toHaveURL(/\/teacher\/dashboard/, { timeout: TIMEOUTS.QUIZ_RESULTS });
        } finally {
            if (session) {
                await Promise.all([
                    teacherPage.request.delete(`${session.api}/quiz/delete/${session.quizId}`, {
                        headers: session.headers,
                    }),
                    teacherPage.request.delete(`${session.api}/room/delete/${session.roomId}`, {
                        headers: session.headers,
                    }),
                ]);
            }
            await teacherContext.close();
            for (const context of studentContexts) {
                await context.close();
            }
        }
    });
});
