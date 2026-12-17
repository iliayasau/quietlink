import { test, expect, type Page, type Browser } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
test.skip(
  !!process.env.UI_ONLY,
  "Requires the real Go server and local OIDC provider",
);
test.afterEach(async ({ page }) => {
  const response = await page.request.get("/api/me");
  if (response.ok()) {
    const me = await response.json();
    await page.request.post("/api/logout", {
      headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": me.csrf },
      data: {},
    });
  }
});
async function login(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in to continue" }).click();
  await expect(
    page.getByRole("heading", { name: "Local test identities" }),
  ).toBeVisible();
  await page.getByLabel("Test identity").selectOption(name);
  await page.getByRole("button", { name: "Continue to QuietLink" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
async function newGuest(
  browser: Browser,
  baseURL: string,
  setup?: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext({
    baseURL,
    permissions: ["camera", "microphone"],
  });
  const page = await context.newPage();
  await setup?.(page);
  await login(page, "Jordan");
  return { page, context };
}
test("two identities complete OIDC, approval, media, controls and hangup", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page, "Avery");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();
  await page.getByRole("button", { name: "Create a private room" }).click();
  const link = await page.getByLabel("Private invitation link").inputValue();
  const guest = await newGuest(browser, baseURL!);
  try {
    await guest.page.goto(link);
    await guest.page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await guest.page.getByRole("button", { name: "Request to join" }).click();
    await expect(
      guest.page.getByRole("heading", {
        name: "Your host will be right with you.",
      }),
    ).toBeVisible();
    await expect(
      guest.page.locator('video[aria-label="Guest video"]'),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Accept", exact: true }).click();
    await expect(page.locator(".connection-label")).toHaveText("Connected", {
      timeout: 30000,
    });
    await expect(guest.page.locator(".connection-label")).toHaveText(
      "Connected",
      { timeout: 30000 },
    );
    await expect
      .poll(() =>
        page
          .locator('video[aria-label="Guest video"]')
          .evaluate((video: HTMLVideoElement) => video.videoWidth),
      )
      .toBeGreaterThan(0);
    await page
      .getByRole("button", { name: "Mute microphone", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Unmute microphone", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      await page
        .locator('video[aria-label="Your camera preview"]')
        .evaluate(
          (video: HTMLVideoElement) =>
            (video.srcObject as MediaStream).getAudioTracks()[0].enabled,
        ),
    ).toBe(false);
    await page
      .getByRole("button", { name: "Turn camera off", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Turn camera on", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await page
      .getByRole("button", { name: "Turn camera on", exact: true })
      .click();
    const newSocket = page.waitForEvent("websocket");
    await page.getByRole("button", { name: "Reconnect call" }).click();
    await newSocket;
    await expect(page.locator(".connection-label")).toHaveText("Connected", {
      timeout: 30000,
    });
    await expect
      .poll(() =>
        page
          .locator('video[aria-label="Guest video"]')
          .evaluate((video: HTMLVideoElement) => video.videoWidth),
      )
      .toBeGreaterThan(0);
    await page.screenshot({
      path: test.info().outputPath("call-desktop.png"),
      fullPage: true,
    });
    const accessibility = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(accessibility.violations).toEqual([]);
    const tracks = await guest.page
      .locator('video[aria-label="Your camera preview"]')
      .evaluateHandle((video: HTMLVideoElement) =>
        (video.srcObject as MediaStream).getTracks(),
      );
    await guest.page
      .getByRole("button", { name: "Leave", exact: true })
      .click();
    await expect(
      guest.page.getByRole("status").filter({ hasText: "You left the room" }),
    ).toBeVisible();
    await expect(
      guest.page.getByRole("button", { name: "Mute microphone", exact: true }),
    ).toBeDisabled();
    expect(
      await tracks.evaluate(
        (value) =>
          value.length === 2 &&
          value.every((track) => track.readyState === "ended"),
      ),
    ).toBe(true);
    await expect(
      page.getByRole("heading", { name: "Save a seat for someone." }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(
      page.getByRole("link", { name: "Sign in to continue" }),
    ).toBeVisible();
  } finally {
    const response = await guest.page.request.get("/api/me");
    if (response.ok()) {
      const me = await response.json();
      await guest.page.request.post("/api/logout", {
        headers: { Origin: baseURL!, "X-CSRF-Token": me.csrf },
        data: {},
      });
    }
    await guest.context.close();
  }
});
test("declined guest loses room access and used invitation cannot be replayed", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page, "Avery");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();
  await page.getByRole("button", { name: "Create a private room" }).click();
  const link = await page.getByLabel("Private invitation link").inputValue();
  const guest = await newGuest(browser, baseURL!);
  try {
    await guest.page.goto(link);
    await guest.page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await guest.page.getByRole("button", { name: "Request to join" }).click();
    await page.getByRole("button", { name: "Decline" }).click();
    await expect(guest.page.getByRole("alert")).toContainText("declined");
    await guest.page.goto(link);
    await guest.page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await guest.page.getByRole("button", { name: "Request to join" }).click();
    await expect(guest.page.getByRole("alert")).toContainText("already used");
  } finally {
    const response = await guest.page.request.get("/api/me");
    if (response.ok()) {
      const me = await response.json();
      await guest.page.request.post("/api/logout", {
        headers: { Origin: baseURL!, "X-CSRF-Token": me.csrf },
        data: {},
      });
    }
    await guest.context.close();
  }
});

test("restores two-way media after the guest loses signaling", async ({
  page,
  browser,
  baseURL,
}) => {
  await login(page, "Avery");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();
  await page.getByRole("button", { name: "Create a private room" }).click();
  const invitation = await page
    .getByLabel("Private invitation link")
    .inputValue();
  const guest = await newGuest(browser, baseURL!, async (guestPage) => {
    await guestPage.addInitScript(() => {
      const sockets: WebSocket[] = [];
      const NativeWebSocket = window.WebSocket;
      window.WebSocket = class extends NativeWebSocket {
        constructor(url: string | URL, protocols?: string | string[]) {
          super(url, protocols);
          if (
            /^\/api\/rooms\/[^/]+\/signal$/.test(new URL(this.url).pathname)
          ) {
            sockets.push(this);
          }
        }
      };
      Object.defineProperty(window, "quietLinkTestSockets", { value: sockets });
    });
  });
  try {
    await guest.page.goto(invitation);
    await guest.page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await guest.page.getByRole("button", { name: "Request to join" }).click();
    await page.getByRole("button", { name: "Accept", exact: true }).click();

    const expectMedia = async (participant: Page) => {
      await expect(participant.locator(".connection-label")).toHaveText(
        "Connected",
      );
      await expect
        .poll(() =>
          participant
            .locator('video[aria-label="Guest video"]')
            .evaluate(async (video: HTMLVideoElement) => {
              const initial = video.getVideoPlaybackQuality().totalVideoFrames;
              return new Promise<number>((resolve) => {
                const callback = video.requestVideoFrameCallback(() => {
                  clearTimeout(deadline);
                  resolve(
                    video.getVideoPlaybackQuality().totalVideoFrames - initial,
                  );
                });
                const deadline = setTimeout(() => {
                  video.cancelVideoFrameCallback(callback);
                  resolve(0);
                }, 500);
              });
            }),
        )
        .toBeGreaterThan(0);
    };
    await Promise.all([expectMedia(page), expectMedia(guest.page)]);
    const sockets = await guest.page.evaluateHandle(
      () =>
        (window as Window & { quietLinkTestSockets?: WebSocket[] })
          .quietLinkTestSockets ?? [],
    );
    const interruptedIndex = await sockets.evaluate((connections) => {
      const active = connections.filter(
        (connection) => connection.readyState === WebSocket.OPEN,
      );
      if (active.length !== 1)
        throw new Error("Expected one open guest signaling socket");
      active[0].close(1000, "Test transport interruption");
      return connections.indexOf(active[0]);
    });
    await expect(guest.page.locator(".connection-label")).toHaveText(
      "Reconnecting",
    );
    await expect
      .poll(() =>
        sockets.evaluate(
          (connections, index) =>
            connections[index]?.readyState === WebSocket.CLOSED &&
            connections
              .slice(index + 1)
              .some((connection) => connection.readyState === WebSocket.OPEN),
          interruptedIndex,
        ),
      )
      .toBe(true);
    await Promise.all([expectMedia(page), expectMedia(guest.page)]);
  } finally {
    const response = await guest.page.request.get("/api/me");
    if (response.ok()) {
      const me = await response.json();
      await guest.page.request.post("/api/logout", {
        headers: { Origin: baseURL!, "X-CSRF-Token": me.csrf },
        data: {},
      });
    }
    await guest.context.close();
  }
});
