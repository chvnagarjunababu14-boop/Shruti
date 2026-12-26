import type {
  CitationCheck,
  Message,
  SpokenSegment,
  TurnMode,
  VoiceClientEvent,
  VoiceServerEvent,
  VoiceSessionState,
  VoiceSettings,
} from "@book-tale/shared";

export interface VoiceTurnContext {
  mode?: TurnMode;
  groupCode?: string;
  useMemory?: boolean;
  messages?: Message[];
  interruptedSegment?: SpokenSegment;
  voice?: VoiceSettings;
  customPrompt?: string;
}

export interface VoiceClientCallbacks {
  onState(state: VoiceSessionState): void;
  onPartial(turnId: string, text: string): void;
  onFinal(turnId: string, text: string): void;
  onSegment(replyId: string, segment: SpokenSegment): void;
  onComplete(replyId: string, interrupted: boolean, grounding?: CitationCheck): void;
  onError(code: string, message: string): void;
}

export interface VoiceClient {
  startTurn(context: VoiceTurnContext): Promise<void>;
  endTurn(): void;
  startDigest(context: VoiceTurnContext): Promise<void>;
  stopReply(): SpokenSegment | undefined;
  dispose(): void;
}

function makeId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function createVoiceClient(bookId: string, callbacks: VoiceClientCallbacks): VoiceClient {
  let ws: WebSocket | null = null;
  let connectPromise: Promise<WebSocket> | null = null;
  let disposed = false;

  // Capture state
  let micStream: MediaStream | null = null;
  let captureCtx: AudioContext | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let activeTurnId: string | null = null;

  // Playback state
  let playCtx: AudioContext | null = null;
  let nextPlayTime = 0;
  const activeSources = new Set<AudioBufferSourceNode>();
  let activeReplyId: string | null = null;
  let currentSegment: SpokenSegment | null = null;
  let lastHeardSegment: SpokenSegment | null = null;
  let stoppedReplyId: string | null = null;

  const sendJson = (socket: WebSocket, event: VoiceClientEvent) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(event));
    }
  };

  const ensurePlaybackCtx = () => {
    if (!playCtx || playCtx.state === "closed") {
      playCtx = new AudioContext({ sampleRate: 24000 });
      nextPlayTime = playCtx.currentTime;
    }
    if (playCtx.state === "suspended") {
      void playCtx.resume();
    }
    return playCtx;
  };

  const clearAudioQueue = () => {
    for (const source of activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    activeSources.clear();
    if (playCtx && playCtx.state !== "closed") {
      nextPlayTime = playCtx.currentTime;
    }
  };

  const enqueuePcm24k = (pcmBuffer: ArrayBuffer) => {
    if (!activeReplyId || activeReplyId === stoppedReplyId || pcmBuffer.byteLength < 2) {
      return;
    }
    const ctx = ensurePlaybackCtx();
    const samples = Math.floor(pcmBuffer.byteLength / 2);
    const view = new Int16Array(pcmBuffer, 0, samples);
    const audioBuffer = ctx.createBuffer(1, samples, 24000);
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < samples; i += 1) {
      channelData[i] = view[i] / 0x8000;
    }

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, nextPlayTime);
    nextPlayTime = startAt + audioBuffer.duration;
    const replyIdForChunk = activeReplyId;
    const segmentForChunk = currentSegment;

    if (segmentForChunk) {
      lastHeardSegment = segmentForChunk;
    }

    activeSources.add(source);
    source.onended = () => {
      activeSources.delete(source);
      if (
        ws &&
        replyIdForChunk &&
        replyIdForChunk === activeReplyId &&
        segmentForChunk &&
        activeSources.size === 0
      ) {
        sendJson(ws, {
          type: "segment.played",
          replyId: replyIdForChunk,
          segmentId: segmentForChunk.segmentId,
        });
      }
    };
    source.start(startAt);
  };

  const stopMicCapture = () => {
    if (workletNode) {
      workletNode.port.onmessage = null;
      try {
        workletNode.disconnect();
      } catch {
        // ignore
      }
      workletNode = null;
    }
    if (micStream) {
      for (const track of micStream.getTracks()) track.stop();
      micStream = null;
    }
    if (captureCtx && captureCtx.state !== "closed") {
      void captureCtx.close();
      captureCtx = null;
    }
  };

  const connect = (): Promise<WebSocket> => {
    if (disposed) return Promise.reject(new Error("Voice client disposed."));
    if (ws && ws.readyState === WebSocket.OPEN) return Promise.resolve(ws);
    if (connectPromise) return connectPromise;

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${location.host}/api/voice?bookId=${encodeURIComponent(bookId)}`;

    connectPromise = new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      let settled = false;

      socket.addEventListener("open", () => {
        if (disposed) {
          socket.close();
          reject(new Error("Voice client disposed."));
          return;
        }
        settled = true;
        ws = socket;
        connectPromise = null;
        resolve(socket);
      });

      socket.addEventListener("message", (event) => {
        if (disposed) return;
        if (event.data instanceof ArrayBuffer) {
          enqueuePcm24k(event.data);
          return;
        }
        let parsed: VoiceServerEvent;
        try {
          parsed = JSON.parse(String(event.data)) as VoiceServerEvent;
        } catch {
          return;
        }
        switch (parsed.type) {
          case "session.state":
            callbacks.onState(parsed.state);
            break;
          case "transcript.partial":
            callbacks.onPartial(parsed.turnId, parsed.text);
            break;
          case "transcript.final":
            callbacks.onFinal(parsed.turnId, parsed.text);
            break;
          case "reply.segment":
            if (parsed.replyId === stoppedReplyId) return;
            if (activeReplyId !== parsed.replyId) {
              activeReplyId = parsed.replyId;
              stoppedReplyId = null;
              lastHeardSegment = null;
            }
            currentSegment = parsed.segment;
            callbacks.onSegment(parsed.replyId, parsed.segment);
            break;
          case "reply.segment_end":
            break;
          case "reply.complete":
            if (parsed.replyId === activeReplyId) {
              activeReplyId = null;
              currentSegment = null;
            }
            callbacks.onComplete(parsed.replyId, parsed.interrupted, parsed.grounding);
            break;
          case "error":
            callbacks.onError(parsed.code, parsed.message);
            break;
        }
      });

      socket.addEventListener("error", () => {
        if (!settled) {
          settled = true;
          connectPromise = null;
          reject(new Error("Could not connect to voice server."));
        } else {
          callbacks.onError("WS_ERROR", "Voice connection lost. You can keep typing.");
        }
      });

      socket.addEventListener("close", () => {
        if (ws === socket) ws = null;
        connectPromise = null;
        stopMicCapture();
        if (!settled) {
          settled = true;
          reject(new Error("Voice connection closed before opening."));
        } else if (!disposed) {
          callbacks.onState("ready");
        }
      });
    });

    return connectPromise;
  };

  const stopReplyInternal = (): SpokenSegment | undefined => {
    const heard = lastHeardSegment ?? currentSegment ?? undefined;
    const replyToStop = activeReplyId;
    if (replyToStop) {
      stoppedReplyId = replyToStop;
    }
    activeReplyId = null;
    currentSegment = null;
    clearAudioQueue();
    if (ws && replyToStop) {
      sendJson(ws, { type: "reply.stop", replyId: replyToStop });
    }
    return heard;
  };

  return {
    async startTurn(context) {
      if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
        throw new Error("Microphone capture is not supported in this browser. You can keep typing.");
      }
      stopReplyInternal();
      ensurePlaybackCtx();
      const socket = await connect();

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (disposed) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      try {
        const audioCtx = new AudioContext();
        await audioCtx.audioWorklet.addModule("/audio/pcm-processor.js");
        const source = audioCtx.createMediaStreamSource(stream);
        const node = new AudioWorkletNode(audioCtx, "pcm-16k-processor");
        const turnId = makeId();
        activeTurnId = turnId;
        micStream = stream;
        captureCtx = audioCtx;
        workletNode = node;
        lastHeardSegment = null;
        stoppedReplyId = null;

        sendJson(socket, {
          type: "turn.start",
          turnId,
          language: context.voice?.languageCode ?? "en-IN",
          mode: context.mode ?? "debate",
          ...(context.groupCode ? { groupCode: context.groupCode } : {}),
          ...(context.useMemory !== undefined ? { useMemory: context.useMemory } : {}),
          ...(context.messages ? { messages: context.messages } : {}),
          ...(context.interruptedSegment ? { interruptedSegment: context.interruptedSegment } : {}),
          ...(context.voice ? { voice: context.voice } : {}),
          ...(context.customPrompt?.trim() ? { customPrompt: context.customPrompt.trim() } : {}),
        });

        node.port.onmessage = (event) => {
          if (
            disposed ||
            activeTurnId !== turnId ||
            !ws ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          ws.send(event.data as ArrayBuffer);
        };
        source.connect(node);
      } catch (err) {
        for (const track of stream.getTracks()) track.stop();
        stopMicCapture();
        throw err;
      }
    },

    endTurn() {
      const turnId = activeTurnId;
      activeTurnId = null;
      stopMicCapture();
      if (ws && turnId) {
        sendJson(ws, { type: "turn.end", turnId });
      }
    },

    async startDigest(context) {
      stopReplyInternal();
      ensurePlaybackCtx();
      const socket = await connect();
      stoppedReplyId = null;
      lastHeardSegment = null;
      sendJson(socket, {
        type: "turn.text",
        turnId: makeId(),
        text: "Deliver the spoken briefing.",
        mode: "digest",
        ...(context.groupCode ? { groupCode: context.groupCode } : {}),
        ...(context.useMemory !== undefined ? { useMemory: context.useMemory } : {}),
        ...(context.voice ? { voice: context.voice } : {}),
        ...(context.customPrompt?.trim() ? { customPrompt: context.customPrompt.trim() } : {}),
      });
    },

    stopReply() {
      if (activeTurnId) {
        const turnId = activeTurnId;
        activeTurnId = null;
        stopMicCapture();
        if (ws) sendJson(ws, { type: "turn.end", turnId });
      }
      return stopReplyInternal();
    },

    dispose() {
      disposed = true;
      activeTurnId = null;
      stopMicCapture();
      clearAudioQueue();
      if (playCtx && playCtx.state !== "closed") {
        void playCtx.close();
        playCtx = null;
      }
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    },
  };
}
