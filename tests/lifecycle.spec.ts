import { test, expect, type Page } from "@playwright/test";

const room = {
  id: "lifecycle",
  role: "guest",
  status: "admitted",
  host: "Avery",
  guest: "Jordan",
};
async function account(page: Page) {
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        name: "Jordan",
        csrf: "test",
        iceServers: [],
        currentRoom: room,
      },
    }),
  );
  await page.route("**/api/rooms/lifecycle", (route) =>
    route.fulfill({ json: room }),
  );
}

declare global {
  interface Window {
    mediaTest: { tracks: MediaStreamTrack[]; release: () => void };
    signalTest: {
      message: (type: string, epoch?: number) => void;
      close: () => void;
      release: () => void;
      releaseOld: () => void;
      created: number;
      descriptions: number;
      answers: number;
      closed: number;
      sent: string[];
    };
  }
}

for (const status of [404, 401, "leaving the room"] as const) {
  test(`late camera permission stops all tracks after ${status}`, async ({
    page,
  }) => {
    await account(page);
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(
        navigator.mediaDevices,
      );
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const media = await original(constraints);
        return new Promise((resolve) => {
          window.mediaTest = {
            tracks: media.getTracks(),
            release: () => resolve(media),
          };
        });
      };
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await expect
      .poll(() => page.evaluate(() => window.mediaTest?.tracks.length ?? 0))
      .toBe(2);
    if (status === "leaving the room") {
      await page.route("**/api/rooms/lifecycle/leave", (route) => {
        expect(route.request().method()).toBe("POST");
        return route.fulfill({ json: {} });
      });
      await page.getByRole("button", { name: "Leave", exact: true }).click();
      await expect(
        page.getByText("You left the room. Your camera and microphone are off."),
      ).toBeVisible();
    } else {
      await page.route("**/api/rooms/lifecycle", (route) =>
        route.fulfill({ status, json: { error: "Ended" } }),
      );
    }
    await expect(
      page.getByRole("button", { name: "Leave", exact: true }),
    ).toHaveCount(0);
    expect(
      await page.evaluate(() => window.mediaTest.tracks.map((t) => t.readyState)),
    ).toEqual(["live", "live"]);
    await page.evaluate(() => window.mediaTest.release());
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.mediaTest.tracks.every((t) => t.readyState === "ended"),
        ),
      )
      .toBe(true);
    await expect(
      page.getByRole("button", { name: "Mute microphone", exact: true }),
    ).toBeDisabled();
    await expect(page.locator("video")).toHaveCount(0);
  });
}

for (const boundary of [
  "close",
  "reset",
  "overflow",
  "pending-reset",
  "late-reset",
] as const) {
  test(`delayed negotiation discards stale work on ${boundary}`, async ({
    page,
  }) => {
    await account(page);
    await page.addInitScript(() => {
      const h = (window.signalTest = {
        message: (_type: string, _epoch = 1) => {},
        close: () => {},
        release: () => {},
        releaseOld: () => {},
        created: 0,
        descriptions: 0,
        answers: 0,
        closed: 0,
        sent: [] as string[],
      });
      class Socket {
        static OPEN = 1;
        readyState = 1;
        onmessage: ((event: { data: string }) => void) | null = null;
        onclose: ((event: { code: number }) => void) | null = null;
        constructor() {
          h.message = (type, epoch = 1) =>
            this.onmessage?.({
              data: JSON.stringify({ type, epoch, sdp: "v=0" }),
            });
          h.close = () => this.close();
        }
        send(value: string) {
          h.sent.push(value);
        }
        close(code = 1000) {
          if (code !== 1000 && (code < 3000 || code > 4999))
            throw new DOMException("Invalid close code", "InvalidAccessError");
          this.readyState = 3;
          h.closed++;
          this.onclose?.({ code: 1008 });
        }
      }
      class Peer {
        connectionState = "new";
        remoteDescription = null;
        constructor() {
          h.created++;
        }
        addTrack() {}
        close() {}
        setRemoteDescription() {
          h.descriptions++;
          return new Promise<void>((resolve) => {
            h.release = resolve;
          });
        }
        async createAnswer() {
          h.answers++;
          return { type: "answer", sdp: "v=0" };
        }
        async setLocalDescription() {}
        async addIceCandidate() {}
      }
      window.WebSocket = Socket as unknown as typeof WebSocket;
      window.RTCPeerConnection = Peer as unknown as typeof RTCPeerConnection;
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    await expect(page.locator(".connection-label")).toHaveText(
      "Opening the room",
    );
    await page.evaluate(() => {
      window.signalTest.message("reset");
      window.signalTest.message("offer");
    });
    await expect
      .poll(() => page.evaluate(() => window.signalTest.descriptions))
      .toBe(1);
    await page.evaluate((boundary) => {
      const h = window.signalTest;
      h.releaseOld = h.release;
      h.message("offer"); // Queued behind the unresolved remote description.
      if (boundary === "close") h.close();
      else if (boundary !== "overflow") h.message("reset", 2);
      else for (let i = 0; i < 40; i++) h.message("offer");
      if (boundary !== "pending-reset" && boundary !== "late-reset")
        h.release();
    }, boundary);
    // Flush the continuation through a browser task before checking no stale work ran.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(
      await page.evaluate(() => ({
        created: window.signalTest.created,
        descriptions: window.signalTest.descriptions,
        answers: window.signalTest.answers,
      })),
    ).toEqual({
      created: boundary === "close" || boundary === "overflow" ? 1 : 2,
      descriptions: 1,
      answers: 0,
    });
    if (boundary === "close" || boundary === "overflow") {
      expect(await page.evaluate(() => window.signalTest.closed)).toBe(1);
      await expect(page.locator(".connection-label")).toHaveText(
        "Connection ended. Retry to reconnect.",
      );
    } else {
      await page.evaluate(() => window.signalTest.message("offer", 2));
      await expect
        .poll(() => page.evaluate(() => window.signalTest.descriptions))
        .toBe(2);
      // In pending-reset the first promise is never released, even at teardown.
      if (boundary === "late-reset") {
        await page.evaluate(() => window.signalTest.releaseOld());
        await page.evaluate(
          () => new Promise((resolve) => setTimeout(resolve, 0)),
        );
        await page.evaluate(() => window.signalTest.message("offer", 2));
        await page.evaluate(
          () => new Promise((resolve) => setTimeout(resolve, 0)),
        );
        // The old drain's finally must not unlock the active epoch's drain.
        expect(await page.evaluate(() => window.signalTest.descriptions)).toBe(
          2,
        );
      }
      await page.evaluate(() => window.signalTest.release());
      await expect
        .poll(() => page.evaluate(() => window.signalTest.answers))
        .toBe(1);
      expect(
        await page.evaluate(() =>
          window.signalTest.sent
            .map((s) => JSON.parse(s))
            .filter((m) => m.type === "answer")
            .map((m) => m.epoch),
        ),
      ).toEqual([2]);
      if (boundary === "late-reset") {
        await expect
          .poll(() => page.evaluate(() => window.signalTest.descriptions))
          .toBe(3);
        await page.evaluate(() => window.signalTest.release());
        await expect
          .poll(() => page.evaluate(() => window.signalTest.answers))
          .toBe(2);
      }
    }
  });
}

test("keeps recovery visible while the new peer connection is negotiating", async ({
  page,
}) => {
  await account(page);
  await page.routeWebSocket("**/api/rooms/lifecycle/signal", (socket) => {
    socket.send(JSON.stringify({ type: "reset", epoch: 1 }));
  });
  await page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    let setPeerState: (state: RTCPeerConnectionState) => void;
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        sockets.push(this);
      }
    };
    class Peer {
      connectionState: RTCPeerConnectionState = "new";
      onconnectionstatechange?: () => void;
      constructor() {
        setPeerState = (state) => {
          this.connectionState = state;
          this.onconnectionstatechange?.();
        };
      }
      addTrack() {}
      close() {}
    }
    window.RTCPeerConnection = Peer as unknown as typeof RTCPeerConnection;
    window.addEventListener("quietlink-test-drop", () =>
      sockets.at(-1)?.close(),
    );
    for (const state of ["connecting", "connected"] as const) {
      window.addEventListener(`quietlink-test-${state}`, () => {
        setPeerState(state);
      });
    }
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();
  const status = page.locator(".connection-label[role=status]");
  await expect(status).toHaveText("Waiting for the other person");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("quietlink-test-connecting")),
  );
  await expect(status).toHaveText("Connecting securely");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("quietlink-test-connected")),
  );
  await expect(status).toHaveText("Connected");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("quietlink-test-drop")),
  );
  await expect(status).toHaveText("Reconnecting");
  await expect(status).toHaveText("Restoring your call");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("quietlink-test-connecting")),
  );
  await expect(status).toHaveText("Restoring your call");
  await expect(
    page.getByRole("button", { name: "Leave", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("quietlink-test-connected")),
  );
  await expect(status).toHaveText("Connected");
});

test("a short media interruption recovers without reopening signaling", async ({
  page,
}) => {
  await account(page);
  await page.clock.install();
  let sockets = 0;
  await page.routeWebSocket("**/api/rooms/lifecycle/signal", (socket) => {
    sockets++;
    socket.send(JSON.stringify({ type: "reset", epoch: 1 }));
  });
  await page.addInitScript(() => {
    class TestPeer extends RTCPeerConnection {
      private testState: RTCPeerConnectionState = "new";

      override get connectionState() {
        return this.testState;
      }

      constructor(configuration?: RTCConfiguration) {
        super(configuration);
        document.addEventListener("quietlink-test-peer-state", (event) => {
          this.testState = (
            event as CustomEvent<RTCPeerConnectionState>
          ).detail;
          this.dispatchEvent(new Event("connectionstatechange"));
        });
      }
    }
    window.RTCPeerConnection = TestPeer;
  });
  await page.goto("/");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();

  const status = page.locator(".connection-label");
  const localVideo = page.getByLabel("Your camera preview");
  await expect(status).toHaveText("Waiting for the other person");
  const cameraTrack = await localVideo.evaluateHandle(
    (video: HTMLVideoElement) =>
      (video.srcObject as MediaStream).getVideoTracks()[0],
  );

  const setPeerState = (state: RTCPeerConnectionState) =>
    page.evaluate((detail) => {
      document.dispatchEvent(
        new CustomEvent("quietlink-test-peer-state", { detail }),
      );
    }, state);

  await setPeerState("connected");
  await expect(status).toHaveText("Connected");

  await setPeerState("disconnected");
  await expect(status).toHaveText("Connection interrupted");
  await page.clock.runFor(2_000);

  await setPeerState("connected");
  await expect(status).toHaveText("Connected");
  await page.clock.runFor(9_000);

  expect(sockets).toBe(1);
  await expect(status).toHaveText("Connected");
  expect(
    await localVideo.evaluate(
      (video: HTMLVideoElement, track) =>
        (video.srcObject as MediaStream).getVideoTracks()[0] === track &&
        track.readyState === "live",
      cameraTrack,
    ),
  ).toBe(true);
});

test("leaving during signaling retry releases media and cancels reconnection", async ({
  page,
}) => {
  await account(page);
  await page.clock.install();
  let connections = 0;
  let dropSignaling = async () => {};
  await page.routeWebSocket("**/api/rooms/lifecycle/signal", (socket) => {
    connections++;
    socket.send(JSON.stringify({ type: "reset", epoch: 1 }));
    dropSignaling = () =>
      socket.close({ code: 1012, reason: "Service restart" });
  });
  let releaseLeave = () => {};
  const leaveResponse = new Promise<void>((resolve) => {
    releaseLeave = resolve;
  });
  let leaveRequests = 0;
  await page.route("**/api/rooms/lifecycle/leave", async (route) => {
    expect(route.request().method()).toBe("POST");
    leaveRequests++;
    await leaveResponse;
    await route.fulfill({ json: {} });
  });

  await page.goto("/");
  await page
    .getByRole("button", { name: "Enable camera & microphone" })
    .click();
  const status = page.locator(".connection-label");
  await expect(status).toHaveText("Waiting for the other person");
  const tracks = await page
    .getByLabel("Your camera preview")
    .evaluateHandle((video: HTMLVideoElement) =>
      (video.srcObject as MediaStream).getTracks(),
    );
  expect(
    await tracks.evaluate((media) => media.map((track) => track.kind).sort()),
  ).toEqual(["audio", "video"]);

  try {
    await page.clock.pauseAt(
      new Date((await page.evaluate(() => Date.now())) + 100),
    );
    await dropSignaling();
    await expect(status).toHaveText("Reconnecting");
    await page.getByRole("button", { name: "Leave", exact: true }).click();
    await expect.poll(() => leaveRequests).toBe(1);

    await expect
      .poll(() =>
        tracks.evaluate((media) => media.map((track) => track.readyState)),
      )
      .toEqual(["ended", "ended"]);
    await page.clock.runFor(5_000);
    expect(connections).toBe(1);
    await expect(status).not.toHaveText("Reconnecting");
  } finally {
    releaseLeave();
  }
  await expect(
    page.getByText("You left the room. Your camera and microphone are off."),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Leave", exact: true }),
  ).toHaveCount(0);
  expect(connections).toBe(1);
  expect(leaveRequests).toBe(1);
});

for (const firstManualFails of [false, true]) {
  const caseName = firstManualFails
    ? "retry an unsuccessful manual reconnect"
    : "reconnect manually after the automatic attempt ends";
  test(caseName, async ({ page }) => {
    await account(page);
    const signalingPaths: string[] = [];
    const readyEpochs: number[] = [];
    await page.routeWebSocket("**/api/rooms/*/signal", (socket) => {
      signalingPaths.push(new URL(socket.url()).pathname);
      if (signalingPaths.length === 1) {
        void socket.close({ code: 1012 });
      } else if (
        signalingPaths.length === 2 ||
        (firstManualFails && signalingPaths.length === 3)
      ) {
        void socket.close({ code: 1008 });
      } else {
        socket.onMessage((data) => {
          const message = JSON.parse(data.toString());
          if (message.type === "ready") readyEpochs.push(message.epoch);
        });
        socket.send(JSON.stringify({ type: "reset", epoch: 1 }));
      }
    });
    await page.goto("/");
    await page
      .getByRole("button", { name: "Enable camera & microphone" })
      .click();
    const status = page.locator(".connection-label");
    await expect(status).toHaveText("Reconnecting");
    await expect(status).toHaveText("Connection ended. Retry to reconnect.");
    expect(signalingPaths).toHaveLength(2);

    const video = page.locator("video");
    const cameraTrack = async () =>
      video.evaluate((element: HTMLVideoElement) => {
        const track = (
          element.srcObject as MediaStream | null
        )?.getVideoTracks()[0];
        return track ? { id: track.id, state: track.readyState } : null;
      });
    const before = await cameraTrack();
    expect(before).toEqual({ id: expect.any(String), state: "live" });

    await page.getByRole("button", { name: "Reconnect call" }).click();
    if (firstManualFails) {
      await expect.poll(() => signalingPaths.length).toBe(3);
      await expect(status).toHaveText("Connection ended. Retry to reconnect.");
      expect(await cameraTrack()).toEqual(before);
      await page.getByRole("button", { name: "Reconnect call" }).click();
    }
    await expect(status).toHaveText("Waiting for the other person");
    await expect.poll(() => readyEpochs).toEqual([1]);
    expect(signalingPaths).toEqual(
      Array(firstManualFails ? 4 : 3).fill("/api/rooms/lifecycle/signal"),
    );
    expect(await cameraTrack()).toEqual(before);
    await expect(
      page.getByRole("button", { name: "Leave", exact: true }),
    ).toBeEnabled();
  });
}

test("delayed waiting snapshot cannot undo host admission", async ({
  page,
}) => {
  const waiting = { ...room, status: "waiting", guest: undefined };
  await page.route("**/api/me", (route) =>
    route.fulfill({
      json: {
        name: "Jordan",
        csrf: "test",
        iceServers: [],
        currentRoom: waiting,
      },
    }),
  );
  let release: () => void = () => {};
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  let polls = 0;
  await page.route("**/api/rooms/lifecycle", async (route) => {
    if (++polls === 1) {
      await delayed;
      await route.fulfill({ json: waiting });
    } else {
      await route.fulfill({ json: room });
    }
  });
  await page.goto("/");
  await expect(
    page.getByText("Your host will be right with you."),
  ).toBeVisible();
  await expect(page.getByText("The room is yours.")).toBeVisible();
  const stale = page.waitForResponse("**/api/rooms/lifecycle");
  release();
  await (await stale).finished();
  // Wait for the fetch continuation and React's render before the next poll.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.getByText("Your host will be right with you.")).toHaveCount(
    0,
    { timeout: 500 },
  );
  await expect(page.getByText("The room is yours.")).toBeVisible();
});

test("plain-text unauthorized response clears the saved session", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("ql_room", "lifecycle"));
  await page.route("**/api/me", (route) =>
    route.fulfill({
      status: 401,
      contentType: "text/plain",
      body: "Unauthorized",
    }),
  );
  await page.goto("/");
  await expect(
    page.getByRole("link", { name: "Sign in to continue" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("ql_room"))).toBeNull();
});
