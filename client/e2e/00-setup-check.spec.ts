import { expect, test } from '@playwright/test';
import {
    loginAsTeacher,
    expandRoomsSection,
    createRoomFromDashboard,
    getTeacherApiContext,
    wipeUserRooms,
    TIMEOUTS,
    TEST_QUIZ_NAME,
    TEST_ROOM_NAME,
    DEFAULT_FOLDER_NAME,
    DEBUG_SNIPPET_CHARS,
} from './helpers';

test.describe('E2E Setup Check', () => {
    test('Ensure test prerequisites exist: user, folder, room, quiz', async ({
        browser
    }) => {
        test.setTimeout(TIMEOUTS.SETUP_CHECK_WORKFLOW);

        const context = await browser.newContext();
        const page = await context.newPage();

        page.on('dialog', async dialog => {
            console.log('Dialog:', dialog.message());
            await dialog.accept();
        });

        try {
            console.log('Checking test user...');

            await loginAsTeacher(page);
            console.log('Test user exists and login successful');

            await page.goto('/teacher/dashboard');
            await page.waitForLoadState('networkidle');
            await page.waitForTimeout(TIMEOUTS.PAGE_STABILIZE);

            // If auth expired mid-session, the goto above may redirect to /login
            const currentUrl = await page.url();
            console.log('Current URL after dashboard navigation:', currentUrl);
            if (currentUrl.includes('login')) {
                console.log('ERROR: Got redirected to login - auth may have failed, retrying...');
                await loginAsTeacher(page);
                await page.goto('/teacher/dashboard');
                await page.waitForLoadState('networkidle');
                await page.waitForTimeout(TIMEOUTS.PAGE_STABILIZE);
            }

            await page.waitForLoadState('networkidle');
            await page.waitForTimeout(TIMEOUTS.PAGE_STABILIZE);

            // Verify the dashboard is fully rendered
            const dashboardHeader = page.getByRole('heading', { name: /tableau de bord/i });
            try {
                await dashboardHeader.waitFor({ state: 'visible', timeout: TIMEOUTS.DASHBOARD_HEADER });
                console.log('Dashboard header visible');
            } catch {
                console.log('WARNING: Dashboard header not found, taking screenshot...');
                await page.screenshot({ path: 'setup-check-dashboard-not-loaded.png' });
                console.log('Current URL:', await page.url());
                const bodyHTML = await page.locator('body').innerHTML();
                console.log(`Page body (first ${DEBUG_SNIPPET_CHARS} chars):`, bodyHTML.substring(0, DEBUG_SNIPPET_CHARS));
            }

            // Extra wait for heavy React component renders
            await page.waitForTimeout(TIMEOUTS.MANAGE_ROOM_LOAD);

            await page.screenshot({ path: 'setup-check-dashboard-loaded.png' });

            const roomSelectContainer = page.locator('[data-testid="room-select-container"]');
            const roomSelectVisible = await roomSelectContainer
                .isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE })
                .catch(() => false);
            console.log('Room select container visible:', roomSelectVisible);

            // Check default folder

            console.log('Checking default folder...');

            let folderExists = false;
            try {
                await page.waitForTimeout(TIMEOUTS.ACTION_SETTLE);
                folderExists = await page
                    .locator(`text=${DEFAULT_FOLDER_NAME}`)
                    .first()
                    .isVisible({ timeout: TIMEOUTS.ELEMENT_OPTIONAL });
            } catch {
                folderExists = false;
            }

            if (!folderExists) {
                console.log('Creating default folder');

                let createFolderBtn = page.locator('[data-testid="create-folder-btn"]');
                if (!(await createFolderBtn.isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE }).catch(() => false))) {
                    console.log('data-testid not found, trying text selector...');
                    createFolderBtn = page.getByRole('button', { name: /nouveau dossier/i }).first();
                }

                if (!(await createFolderBtn.isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE }).catch(() => false))) {
                    console.log('Button not visible, trying to expand folders section...');
                    const expandBtn = page.getByRole('button', { name: /dossiers/i }).first();
                    if (await expandBtn.isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE }).catch(() => false)) {
                        await expandBtn.click();
                        await page.waitForTimeout(TIMEOUTS.SELECTION_REGISTER);
                    }
                }

                await createFolderBtn.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
                await createFolderBtn.click();

                await page.waitForTimeout(TIMEOUTS.DROPDOWN_ANIMATION);

                const folderDialog = page.locator('[role="dialog"]');
                await folderDialog.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_OPTIONAL });

                await page.screenshot({ path: 'setup-check-folder-dialog.png' });

                let folderInput = folderDialog.locator('input').first();
                if (!(await folderInput.isVisible({ timeout: TIMEOUTS.ACTION_SETTLE }).catch(() => false))) {
                    folderInput = page.getByLabel(/titre du dossier/i);
                }
                await folderInput.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_OPTIONAL });
                await folderInput.fill(DEFAULT_FOLDER_NAME);

                await folderDialog.getByRole('button', { name: /cr[eé]er/i }).first().click();

                await page.waitForTimeout(TIMEOUTS.ACTION_SETTLE);
                console.log('Default folder created');
            } else {
                console.log('Default folder exists');
            }

            // Keep a single TEST room (duplicate titles break join-by-name).
            console.log(`Checking ${TEST_ROOM_NAME} room`);
            const { api, headers } = await getTeacherApiContext(page);
            await wipeUserRooms(page, api, headers, [TEST_ROOM_NAME]);

            await page.goto('/teacher/dashboard');
            await page.waitForLoadState('networkidle');
            await expandRoomsSection(page);

            let testRoomExists = await page
                .getByRole('button', { name: TEST_ROOM_NAME, exact: true })
                .first()
                .isVisible({ timeout: TIMEOUTS.ELEMENT_OPTIONAL })
                .catch(() => false);
            console.log(`${TEST_ROOM_NAME} room exists:`, testRoomExists);

            if (!testRoomExists) {
                console.log(`Creating ${TEST_ROOM_NAME} room...`);
                await createRoomFromDashboard(page, TEST_ROOM_NAME);
                await expect(page.getByRole('button', { name: TEST_ROOM_NAME, exact: true })).toBeVisible({
                    timeout: TIMEOUTS.ELEMENT_VISIBLE,
                });
                console.log(`${TEST_ROOM_NAME} room created`);
            } else {
                console.log(`${TEST_ROOM_NAME} room exists`);
            }

            // Check TESTQUIZ

            console.log(`Checking ${TEST_QUIZ_NAME}`);

            let testQuizExists = false;
            try {
                await page.waitForSelector('.quiz', { timeout: TIMEOUTS.ELEMENT_VISIBLE });
                testQuizExists = await page
                    .locator('.quiz')
                    .filter({ hasText: TEST_QUIZ_NAME })
                    .isVisible({ timeout: TIMEOUTS.ELEMENT_OPTIONAL });
            } catch {
                testQuizExists = await page
                    .locator(`text=${TEST_QUIZ_NAME}`)
                    .first()
                    .isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE })
                    .catch(() => false);
            }

            if (!testQuizExists) {
                console.log(`Creating ${TEST_QUIZ_NAME}`);

                const token = await page.evaluate(() => JSON.parse(localStorage.getItem('jwt') ?? '{}').token);
                expect(token).toBeTruthy();
                const api = `${new URL(page.url()).origin}/api`;
                const headers = { Authorization: `Bearer ${token}` };

                const foldersResponse = await page.request.get(`${api}/folder/getUserFolders`, { headers });
                await expect(foldersResponse).toBeOK();
                const { data: folders } = await foldersResponse.json() as { data: { _id: string; title: string }[] };
                const defaultFolder =
                    folders.find((folder) => folder.title === DEFAULT_FOLDER_NAME) ?? folders[0];
                expect(defaultFolder?._id, 'A folder is required to create TESTQUIZ').toBeTruthy();

                const quizResponse = await page.request.post(`${api}/quiz/create`, {
                    headers,
                    data: {
                        folderId: defaultFolder._id,
                        title: TEST_QUIZ_NAME,
                        content: [
                            'Two plus two is four. {TRUE}',
                            'Three is even. {FALSE}',
                        ],
                    },
                });
                await expect(quizResponse).toBeOK();

                await page.goto('/teacher/dashboard');
                await page.waitForLoadState('networkidle');
                await expect(page.locator('.quiz').filter({ hasText: TEST_QUIZ_NAME })).toBeVisible({
                    timeout: TIMEOUTS.QUIZ_LIST,
                });
                console.log(`${TEST_QUIZ_NAME} created`);
            } else {
                console.log(`${TEST_QUIZ_NAME} exists`);
            }

            console.log('Setup check completed successfully');

        } finally {
            await context.close();
        }
    });
});
