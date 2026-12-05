import { expect, type Page } from '@playwright/test';

//Shared test data constants

export const STUDENT_COUNT = 3;
export const TEST_QUIZ_NAME = 'TESTQUIZ';
export const TEST_ROOM_NAME = 'TEST';
export const DEFAULT_FOLDER_NAME = 'Dossier par défaut';

/** Max chars to print when dumping raw HTML for debugging */
export const DEBUG_SNIPPET_CHARS = 1_500;

// Timeout constants (ms)

export const TIMEOUTS = {
    //  Full test budgets 
    SETUP_CHECK_WORKFLOW:         120_000,
    QUIZ_CREATE_WORKFLOW:         180_000,
    QUIZ_LAUNCH_WORKFLOW:         300_000,
    PERSISTENCE_WORKFLOW:         360_000,
    DELAYED_PERSISTENCE_WORKFLOW: 300_000,

    // Element visibility
    DASHBOARD_HEADER:  30_000,
    QUIZ_LIST:         15_000,
    ELEMENT_VISIBLE:   10_000,
    ELEMENT_OPTIONAL:   5_000,

    // Page stabilisation 
    PAGE_STABILIZE:    3_000,
    MANAGE_ROOM_LOAD:  5_000,
    ACTION_SETTLE:     2_000,   // wait after a create / delete / save to take effect

    // MUI dropdown interactions 
    DROPDOWN_ANIMATION: 1_500,
    LISTBOX_APPEAR:     5_000,
    SELECTION_REGISTER: 1_000,

    // Quiz flow timing 
    QUIZ_START:          3_000,
    QUESTION_TRANSITION: 2_000,
    QUESTION_ADVANCE:    1_500,
    FINISH_SETTLE:       1_000,

    // Student flow 
    STUDENT_JOIN_LOAD: 2_000,
    QUIZ_RESULTS:     30_000,
} as const;


// Stagger increments for simulating realistic multi-student behaviour.

export const STAGGER = {
    ANSWER_BASE:       1_000,
    ANSWER_STEP:         500,  // used in standard quiz flow
    ANSWER_STEP_SLOW:    800,  // used in persistence check flow
    JOIN_STEP:         2_000,  // delay between successive student joins
    SLOW_ANSWER_BASE:  3_000,  // base delay for the "slow student" scenario
    SLOW_ANSWER_STEP:  2_000,  // per-student increment in "slow student" scenario
} as const;

//Credential helpers 

export function getE2ECredentials(): { email: string; password: string } {
    const email = process.env.E2E_TEST_USER_EMAIL || process.env.TEST_USER_EMAIL || '';
    const password = process.env.E2E_TEST_USER_PASSWORD || process.env.TEST_USER_PASSWORD || '';

    if (!email || !password) {
        throw new Error(
            'E2E credentials are not set. Provide either E2E_TEST_USER_EMAIL and E2E_TEST_USER_PASSWORD or TEST_USER_EMAIL and TEST_USER_PASSWORD .',
        );
    }

    return { email, password };
}

export function maskedEmail(email: string) {
    // Mask the middle of the address for safer logging
    const atIndex = email.indexOf('@');

    // If the input is malformed (no '@'), avoid leaking it and return a fixed mask
    if (atIndex === -1) {
        return '***';
    }

    if (atIndex < 2) {
        return '***' + email.substring(atIndex);
    }

    return email.replace(/(.{2})(.*)(@.*)/, '$1***$3');
}

// Page action helpers

export async function loginAsTeacher(page: Page): Promise<void> {
    await page.goto('/login');
    await page.waitForLoadState('networkidle');

    const { email, password } = getE2ECredentials();

    const emailInput = page.getByLabel('Email').or(page.locator('input[type="email"]')).first();
    await emailInput.fill(email);

    const passwordInput = page.locator('input[type="password"]').first();
    await passwordInput.fill(password);

    const loginButton = page
        .getByRole('button', { name: /login|se connecter/i })
        .first();
    await loginButton.click();

    await page.waitForURL(/\/dashboard|\/teacher/);
}


// Selects the first available room
 
export async function fillMonacoEditor(page: Page, content: string): Promise<void> {
    const container = page.locator('.editor-v2-monaco');
    await container.click();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(content);
}

export async function getMonacoEditorValue(page: Page): Promise<string> {
    return page.evaluate(
        () => (window as any).monaco?.editor?.getModels()?.[0]?.getValue() ?? ''
    );
}

export async function selectActiveRoom(page: Page): Promise<void> {
    // Try selectors from most to least specific
    let roomDropdown = page.locator('#room-select');
    let dropdownVisible = await roomDropdown.isVisible({ timeout: 2_000 }).catch(() => false);

    if (!dropdownVisible) {
        roomDropdown = page.locator('[data-testid="room-select-display"]');
        dropdownVisible = await roomDropdown.isVisible({ timeout: 2_000 }).catch(() => false);
    }

    if (!dropdownVisible) {
        roomDropdown = page
            .locator('[data-testid="room-select-container"]')
            .locator('.MuiSelect-select');
        dropdownVisible = await roomDropdown.isVisible({ timeout: 2_000 }).catch(() => false);
    }

    if (!dropdownVisible) {
        roomDropdown = page.locator('.MuiSelect-select').first();
        dropdownVisible = await roomDropdown.isVisible({ timeout: 2_000 }).catch(() => false);
    }

    if (!dropdownVisible) {
        roomDropdown = page.locator('[role="combobox"]').first();
        dropdownVisible = await roomDropdown.isVisible({ timeout: 2_000 }).catch(() => false);
    }

    if (!dropdownVisible) {
        console.log('WARNING: Room dropdown not found on page!');
        return;
    }

    const dropdownText = (await roomDropdown.textContent())?.trim() ?? '';
    console.log('Dropdown current text:', dropdownText);

    // Prefer the shared TEST room even if another leftover room is currently selected.
    const preferredSelected =
        dropdownText === TEST_ROOM_NAME ||
        new RegExp(`^${TEST_ROOM_NAME}\\b`).test(dropdownText);
    if (preferredSelected) {
        console.log('Preferred room already selected:', dropdownText);
        return;
    }

    // Open the dropdown menu
    await roomDropdown.click();
    await page.waitForTimeout(TIMEOUTS.DROPDOWN_ANIMATION);

    const listbox = page.locator('[role="listbox"]');
    const listboxVisible = await listbox
        .isVisible({ timeout: TIMEOUTS.LISTBOX_APPEAR })
        .catch(() => false);

    if (listboxVisible) {
        const options = listbox.locator('[role="option"]');
        const optionCount = await options.count();
        console.log('Number of room options:', optionCount);

        // Prefer an idle TEST room. Selecting a live room navigates into manage-room.
        let preferredIndex = -1;
        let fallbackIndex = -1;
        for (let i = 0; i < optionCount; i++) {
            const optionText = (await options.nth(i).textContent())?.trim() ?? '';
            console.log(`Option ${i}: ${optionText}`);
            if (optionText === TEST_ROOM_NAME || optionText.startsWith(`${TEST_ROOM_NAME} `)) {
                preferredIndex = i;
                break;
            }
            if (fallbackIndex < 0 && optionText && !/aucune/i.test(optionText) && !/en cours/i.test(optionText)) {
                fallbackIndex = i;
            }
        }

        if (preferredIndex >= 0) {
            await options.nth(preferredIndex).click();
            console.log(`Selected idle "${TEST_ROOM_NAME}" room`);
        } else if (fallbackIndex >= 0) {
            await options.nth(fallbackIndex).click();
            console.log('Selected first idle available room');
        } else {
            console.log('WARNING: No idle rooms available to select!');
            await page.keyboard.press('Escape');
        }
    } else {
        console.log('Listbox did not appear – trying keyboard navigation...');
        await page.keyboard.press('ArrowDown');
        await page.waitForTimeout(300);
        await page.keyboard.press('Enter');
    }

    await page.waitForTimeout(TIMEOUTS.SELECTION_REGISTER);
}

export async function expandRoomsSection(page: Page): Promise<void> {
    const roomsHeading = page.getByRole('button', { name: /^Salles$/i }).first();
    await roomsHeading.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    const createRoomBtn = page.getByTestId('create-room-btn');
    if (!(await createRoomBtn.isVisible({ timeout: TIMEOUTS.PAGE_STABILIZE }).catch(() => false))) {
        await roomsHeading.click();
        await createRoomBtn.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    }
}

export async function createRoomFromDashboard(page: Page, title: string): Promise<void> {
    await expandRoomsSection(page);
    await page.getByTestId('create-room-btn').click();
    const input = page.getByTestId('room-name-input');
    await input.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    await input.fill(title);
    await page.getByRole('button', { name: /^Créer$/i }).click();
    await page.waitForTimeout(TIMEOUTS.ACTION_SETTLE);
}

export async function selectRoomInHeader(page: Page, roomTitle: string): Promise<void> {
    const display = page.getByTestId('room-select-display');
    await display.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    await display.click();
    await page.waitForTimeout(TIMEOUTS.DROPDOWN_ANIMATION);
    await page.getByRole('option', { name: new RegExp(`^${roomTitle}\\b`) }).click();
    await page.waitForTimeout(TIMEOUTS.SELECTION_REGISTER);
    await expect(display).toContainText(roomTitle);
}

export async function roomSidebarRow(page: Page, roomTitle: string) {
    return page
        .getByRole('listitem')
        .filter({ has: page.getByRole('button', { name: roomTitle, exact: true }) })
        .first();
}

export async function joinStudentToRoom(
    page: Page,
    roomName: string,
    studentName: string,
    roomId?: string,
): Promise<void> {
    const params = new URLSearchParams({ roomName });
    if (roomId) params.set('roomId', roomId);
    await page.goto(`/student/join-room?${params}`);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(TIMEOUTS.STUDENT_JOIN_LOAD);

    const usernameInput = page.getByPlaceholder(/nom d.utilisateur/i).or(page.locator('input[placeholder*="utilisateur"]')).first();
    await usernameInput.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    await usernameInput.fill(studentName);

    const joinButton = page
        .getByRole('button', { name: 'Rejoindre avec QR Code', exact: true })
        .or(page.getByRole('button', { name: /^Rejoindre$/i }))
        .first();
    await expect(joinButton).toBeEnabled({ timeout: TIMEOUTS.ELEMENT_VISIBLE });
    await joinButton.click();
}

/** Confirm the busy-room replacement dialog when launching over an active quiz. */
export async function confirmQuizReplacementIfNeeded(page: Page): Promise<void> {
    const confirm = page.getByRole('button', { name: /^Confirmer$/i });
    if (await confirm.isVisible({ timeout: TIMEOUTS.ACTION_SETTLE }).catch(() => false)) {
        await confirm.click();
        await page.waitForTimeout(TIMEOUTS.QUIZ_START);
    }
}

/** Select a room by id on the manage-room launch page. */
export async function selectRoomOnLaunchPage(page: Page, roomId: string): Promise<void> {
    const roomSelect = page.getByLabel('Choisir une salle existante:').or(page.locator('select#roomSelect')).first();
    await roomSelect.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });
    await roomSelect.selectOption(roomId);
}

/** Select the shared TEST room on the manage-room launch page and return its title + id. */
export async function selectTestRoomOnLaunchPage(page: Page): Promise<{ roomName: string; roomId: string }> {
    const roomSelect = page.getByLabel('Choisir une salle existante:').or(page.locator('select#roomSelect')).first();
    await roomSelect.waitFor({ state: 'visible', timeout: TIMEOUTS.ELEMENT_VISIBLE });

    const options = roomSelect.locator('option');
    const optionCount = await options.count();
    let selectedValue = '';
    let selectedText = '';
    for (let i = 0; i < optionCount; i++) {
        const text = ((await options.nth(i).textContent()) || '').trim();
        const value = await options.nth(i).getAttribute('value');
        if (value && (text === TEST_ROOM_NAME || text.startsWith(`${TEST_ROOM_NAME} `))) {
            // Prefer an idle TEST room when duplicates exist.
            if (!/quiz en cours/i.test(text) || !selectedValue) {
                selectedValue = value;
                selectedText = text;
                if (!/quiz en cours/i.test(text)) break;
            }
        }
    }
    if (!selectedValue) {
        throw new Error(`Could not find ${TEST_ROOM_NAME} room on the launch page`);
    }

    await roomSelect.selectOption(selectedValue);
    return { roomName: TEST_ROOM_NAME, roomId: selectedValue };
}

/** Question counter shown once the live manage-room UI is active. */
export function questionCounter(page: Page) {
    return page.locator('.manage-room-pagination').getByText(/\d+\s*\/\s*\d+/).first();
}

export async function getTeacherApiContext(page: Page): Promise<{
    api: string;
    headers: { Authorization: string };
}> {
    const token = await page.evaluate(() => JSON.parse(localStorage.getItem('jwt') ?? '{}').token);
    expect(token, 'Teacher login stored an API token').toBeTruthy();
    const api = `${new URL(page.url()).origin}/api`;
    return { api, headers: { Authorization: `Bearer ${token}` } };
}

/** Delete leftover rooms so join-by-name and launch auto-selection stay deterministic. */
export async function wipeUserRooms(
    page: Page,
    api: string,
    headers: { Authorization: string },
    keepTitles: string[] = [],
): Promise<void> {
    const existingRooms = await page.request.get(`${api}/room/getUserRooms`, { headers });
    if (!existingRooms.ok()) return;
    const { data: rooms } = await existingRooms.json() as { data: { _id: string; title: string }[] };
    const keep = new Set(keepTitles);
    const keepSeen = new Set<string>();
    await Promise.all(
        (rooms ?? []).map((room) => {
            if (keep.has(room.title)) {
                if (!keepSeen.has(room.title)) {
                    keepSeen.add(room.title);
                    return Promise.resolve();
                }
            }
            return page.request.delete(`${api}/room/delete/${room._id}`, { headers });
        }),
    );
}
