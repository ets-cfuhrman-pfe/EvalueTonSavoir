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

test.describe('Teacher Launch Quiz with Students in Teacher Mode', () => {
    test(`Complete workflow - Teacher launches quiz, ${STUDENT_COUNT} students join and answer in teacher mode`, async ({
        browser,
    }) => {
        test.setTimeout(TIMEOUTS.QUIZ_LAUNCH_WORKFLOW);

        const teacherContext = await browser.newContext();
        const teacherPage = await teacherContext.newPage();

        teacherPage.on('dialog', async (dialog) => {
            await dialog.accept();
        });

        const studentContexts = [];
        const studentPages = [];
        for (let i = 0; i < STUDENT_COUNT; i++) {
            const context = await browser.newContext();
            const page = await context.newPage();
            studentContexts.push(context);
            studentPages.push(page);
            page.on('dialog', async (dialog) => {
                await dialog.accept();
            });
        }

        let quizId = '';
        let roomId = '';
        let api = '';
        let headers: { Authorization: string } = { Authorization: '' };

        try {
            await loginAsTeacher(teacherPage);
            ({ api, headers } = await getTeacherApiContext(teacherPage));
            await wipeUserRooms(teacherPage, api, headers);

            const folderResponse = await teacherPage.request.get(`${api}/folder/getUserFolders`, { headers });
            await expect(folderResponse).toBeOK();
            const { data: folders } = await folderResponse.json();
            expect(folders[0]?._id).toBeTruthy();

            const quizTitle = `Launch quiz ${suffix()}`;
            const roomName = `LQ${suffix()}`;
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
            ({ quizId } = await quizResponse.json());
            ({ roomId } = await roomResponse.json() as { roomId: string });
            expect(quizId).toBeTruthy();
            expect(roomId).toBeTruthy();

            await teacherPage.goto(`/teacher/manage-room/${quizId}`);
            await teacherPage.waitForLoadState('networkidle');
            await selectRoomOnLaunchPage(teacherPage, roomId);

            await teacherPage.getByRole('button', { name: 'Lancer le quiz', exact: true }).first().click();
            await confirmQuizReplacementIfNeeded(teacherPage);
            await expect(questionCounter(teacherPage)).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });

            const joinPromises = studentPages.map(async (page, index) => {
                await joinStudentToRoom(page, roomName, `Student ${index + 1}`, roomId);
                await expect(
                    page.getByText('Two plus two is four.', { exact: true }),
                ).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
            });
            await Promise.all(joinPromises);

            const counterText = await questionCounter(teacherPage).textContent();
            const totalQuestions = Number.parseInt((counterText || '0 / 1').split('/')[1].trim(), 10);
            expect(totalQuestions).toBeGreaterThan(0);

            for (let q = 1; q <= totalQuestions; q++) {
                await teacherPage.waitForTimeout(TIMEOUTS.QUESTION_TRANSITION);

                const answerPromises = studentPages.map(async (page, index) => {
                    await page.waitForTimeout(STAGGER.ANSWER_BASE + index * STAGGER.ANSWER_STEP);
                    const answerButtons = page.getByRole('button', { name: /vrai|faux/i });
                    await expect(answerButtons.first()).toBeVisible({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
                    await answerButtons.first().click();
                    const submitButton = page.getByRole('button', { name: /r[ée]pondre/i }).first();
                    if (await submitButton.isVisible({ timeout: TIMEOUTS.SELECTION_REGISTER }).catch(() => false)) {
                        await submitButton.click();
                    }
                });
                await Promise.all(answerPromises);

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
            if (api && headers.Authorization) {
                await Promise.all([
                    quizId ? teacherPage.request.delete(`${api}/quiz/delete/${quizId}`, { headers }) : Promise.resolve(),
                    roomId ? teacherPage.request.delete(`${api}/room/delete/${roomId}`, { headers }) : Promise.resolve(),
                ]);
            }
            await teacherContext.close();
            for (const context of studentContexts) {
                await context.close();
            }
        }
    });
});
