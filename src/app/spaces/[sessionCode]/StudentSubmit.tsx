"use client";

import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DrawingPad } from "@/components/DrawingPad";
import { GiphyPicker } from "@/components/GiphyPicker";
import { GroupQuestionsPanel } from "@/components/GroupQuestionsPanel";
import { ParticipantPollOverlay } from "@/components/ParticipantPollOverlay";
import { SessionTimer, formatTimerSeconds } from "@/components/SessionTimer";
import { ImageUploadPanel, type PreparedImage } from "@/components/ImageUploadPanel";
import { SubmissionMarkdown } from "@/components/SubmissionMarkdown";
import { SubmissionMarkdownEditor } from "@/components/SubmissionMarkdownEditor";
import { getOrCreatePollParticipantId } from "@/lib/poll-participant";
import { isMarkdownSubmitShortcut } from "@/lib/submission-markdown-editor";
import {
  studentPresenceHeartbeatIsDue,
  studentStateRefreshDelayMs,
} from "@/lib/student-presence";
import { SESSION_CAPACITY_ERROR_CODE } from "@/lib/participant-capacity";
import type { DrawingData, GifData, ParticipantPoll } from "@/lib/edie-store";
import type {
  SharedParticipantPoll,
  StudentSessionState,
} from "@/lib/student-session-state";

type StudentSubmitProps = {
  initialStudentName: string;
  sessionId: string;
  sessionCode: string;
  spaceCode?: string;
  spaceName?: string;
  prompt: string;
  timerDurationSeconds: number;
  timerEndsAt: string | null;
  imageUploadsEnabled: boolean;
  textInputEnabled: boolean;
  gifInputEnabled: boolean;
  drawingInputEnabled: boolean;
  imageInputEnabled: boolean;
  imageEmbedsEnabled: boolean;
};

type SavedSubmission = {
  id: string;
  text: string;
  drawingData: DrawingData | null;
  gifData: GifData | null;
  createdAt: string;
};

type UploadReceipt = { image: PreparedImage; finalizeTicket: string; uploadEtag: string; submissionId: string };

function uploadImage(url: string, image: PreparedImage, onProgress: (percent: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", image.contentType);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    request.onerror = () => reject(new Error("Could not upload the image."));
    request.onload = () => {
      if (request.status < 200 || request.status >= 300) { reject(new Error("Could not upload the image.")); return; }
      let body: unknown;
      try { body = JSON.parse(request.responseText); } catch { reject(new Error("The image service did not confirm the upload.")); return; }
      const etag = body && typeof body === "object" && "etag" in body ? (body as { etag?: unknown }).etag : null;
      if (typeof etag !== "string" || !etag || etag.length > 256) { reject(new Error("The image service did not confirm the upload.")); return; }
      resolve(etag);
    };
    request.send(image.blob);
  });
}

export function StudentSubmit({
  initialStudentName,
  sessionId,
  sessionCode,
  spaceCode,
  spaceName,
  prompt,
  timerDurationSeconds,
  timerEndsAt,
  imageUploadsEnabled,
  textInputEnabled: initialTextInputEnabled,
  gifInputEnabled: initialGifInputEnabled,
  drawingInputEnabled: initialDrawingInputEnabled,
  imageInputEnabled: initialImageInputEnabled,
  imageEmbedsEnabled: initialImageEmbedsEnabled,
}: StudentSubmitProps) {
  const [currentPrompt, setCurrentPrompt] = useState(prompt);
  const [sessionIsOpen, setSessionIsOpen] = useState(true);
  const [promptUpdatedAt, setPromptUpdatedAt] = useState<Date | null>(null);
  const [currentTimerEndsAt, setCurrentTimerEndsAt] = useState(timerEndsAt);
  const [currentTimerDurationSeconds, setCurrentTimerDurationSeconds] =
    useState(timerDurationSeconds);
  const [studentName, setStudentName] = useState(initialStudentName);
  const [pollParticipantId] = useState(() =>
    typeof window === "undefined" ? "" : getOrCreatePollParticipantId(),
  );
  const lastPresenceHeartbeatAtRef = useRef<number | null>(null);
  const [admissionStatus, setAdmissionStatus] = useState<
    "checking" | "admitted" | "full"
  >("checking");
  const admissionStatusRef = useRef(admissionStatus);
  const [isCheckingCapacity, setIsCheckingCapacity] = useState(false);
  const [activePoll, setActivePoll] = useState<SharedParticipantPoll | null>(null);
  const [pollSelection, setPollSelection] = useState<{ pollId: string; optionIds: string[] } | null>(null);
  const selectionPollIdRef = useRef<string | null>(null);
  const [text, setText] = useState("");
  const [drawingData, setDrawingData] = useState<DrawingData | null>(null);
  const [gifData, setGifData] = useState<GifData | null>(null);
  const [image, setImage] = useState<PreparedImage | null>(null);
  const [textInputEnabled, setTextInputEnabled] = useState(initialTextInputEnabled);
  const [gifInputEnabled, setGifInputEnabled] = useState(initialGifInputEnabled);
  const [drawingInputEnabled, setDrawingInputEnabled] = useState(initialDrawingInputEnabled);
  const [imageInputEnabled, setImageInputEnabled] = useState(initialImageInputEnabled);
  const [imageEmbedsEnabled, setImageEmbedsEnabled] = useState(initialImageEmbedsEnabled);
  const [imageStatus, setImageStatus] = useState("");
  const [isImageProcessing, setIsImageProcessing] = useState(false);
  const [uploadReceipt, setUploadReceipt] = useState<UploadReceipt | null>(null);
  const [drawingResetSignal, setDrawingResetSignal] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  const [website, setWebsite] = useState("");
  const [saved, setSaved] = useState<SavedSubmission | null>(null);

  const remaining = useMemo(() => 2000 - text.length, [text]);
  const activeText = textInputEnabled ? text : "";
  const activeGifData = gifInputEnabled ? gifData : null;
  const activeDrawingData = drawingInputEnabled ? drawingData : null;
  const activeImage = imageInputEnabled ? image : null;
  const hasSubmissionContent =
    activeText.trim().length >= 1 || activeDrawingData !== null || activeGifData !== null || activeImage !== null;

  const applySessionState = useCallback((payload: Partial<StudentSessionState>) => {
    const nextPrompt = payload.session?.prompt;
    const nextIsOpen = payload.session?.isOpen;
    const nextTimerEndsAt = payload.session?.timerEndsAt;
    const nextTimerDurationSeconds = payload.session?.timerDurationSeconds;
    const nextTextInputEnabled = payload.session?.textInputEnabled;
    const nextGifInputEnabled = payload.session?.gifInputEnabled;
    const nextDrawingInputEnabled = payload.session?.drawingInputEnabled;
    const nextImageInputEnabled = payload.session?.imageInputEnabled;
    const nextImageEmbedsEnabled = payload.session?.imageEmbedsEnabled;
    setActivePoll(payload.activePoll ?? null);

    if (typeof nextPrompt === "string") {
      setCurrentPrompt((previousPrompt) => {
        if (previousPrompt !== nextPrompt) {
          setPromptUpdatedAt(new Date());
        }

        return nextPrompt;
      });
    }

    if (typeof nextIsOpen === "boolean") {
      setSessionIsOpen(nextIsOpen);
    }

    setCurrentTimerEndsAt(typeof nextTimerEndsAt === "string" ? nextTimerEndsAt : null);

    if (typeof nextTimerDurationSeconds === "number") {
      setCurrentTimerDurationSeconds(nextTimerDurationSeconds);
    }
    if (typeof nextTextInputEnabled === "boolean") setTextInputEnabled(nextTextInputEnabled);
    if (typeof nextGifInputEnabled === "boolean") setGifInputEnabled(nextGifInputEnabled);
    if (typeof nextDrawingInputEnabled === "boolean") setDrawingInputEnabled(nextDrawingInputEnabled);
    if (typeof nextImageInputEnabled === "boolean") setImageInputEnabled(nextImageInputEnabled);
    if (typeof nextImageEmbedsEnabled === "boolean") setImageEmbedsEnabled(nextImageEmbedsEnabled);
  }, []);

  /** Loads this participant's saved selection once per poll, not on every refresh. */
  const loadPollSelection = useCallback(async (pollId: string | null) => {
    if (pollId === null) {
      selectionPollIdRef.current = null;
      setPollSelection(null);
      return;
    }
    if (!pollParticipantId || selectionPollIdRef.current === pollId) return;

    selectionPollIdRef.current = pollId;
    const query = new URLSearchParams({ participantId: pollParticipantId });
    const response = await fetch(`/api/polls/${pollId}/response?${query}`, {
      cache: "no-store",
    }).catch(() => null);
    if (selectionPollIdRef.current !== pollId) return;
    if (!response) {
      // Network failure: hold the overlay back and retry on the next refresh.
      selectionPollIdRef.current = null;
      return;
    }
    const payload = response.ok ? await response.json().catch(() => null) : null;
    if (selectionPollIdRef.current !== pollId) return;
    setPollSelection({
      pollId,
      optionIds: Array.isArray(payload?.optionIds) ? payload.optionIds.map(String) : [],
    });
  }, [pollParticipantId]);

  /** Shared session state, cached briefly at the CDN. */
  const refreshState = useCallback(async () => {
    const response = await fetch(`/api/sessions/${sessionId}/student/state`).catch(() => null);

    if (!response?.ok) {
      return;
    }

    const payload = (await response.json().catch(() => null)) as StudentSessionState | null;
    if (!payload) return;
    applySessionState(payload);
    void loadPollSelection(payload.activePoll?.id ?? null);
  }, [applySessionState, loadPollSelection, sessionId]);

  /** Reserves (or keeps) this participant's place in the session. */
  const sendPresence = useCallback(async () => {
    if (!pollParticipantId) return;

    if (admissionStatusRef.current !== "admitted") setIsCheckingCapacity(true);
    const response = await fetch(`/api/sessions/${sessionId}/student/presence`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ participantId: pollParticipantId }),
      cache: "no-store",
    }).catch(() => null);
    setIsCheckingCapacity(false);

    if (!response?.ok) {
      return;
    }

    const payload = await response.json().catch(() => null);
    if (payload?.admission?.status === "full") {
      setAdmissionStatus("full");
      return;
    }
    if (payload?.admission?.status === "admitted") {
      lastPresenceHeartbeatAtRef.current = Date.now();
      setAdmissionStatus("admitted");
    }
  }, [pollParticipantId, sessionId]);

  useEffect(() => {
    admissionStatusRef.current = admissionStatus;
  }, [admissionStatus]);

  // Until admitted, keep retrying presence on the fast timer. Once admitted,
  // poll the shared state on the fast timer and send presence on its own,
  // slower heartbeat. Nothing is sent while the tab is hidden.
  const isAdmitted = admissionStatus === "admitted";

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      if (!isAdmitted) {
        void sendPresence();
        return;
      }
      void refreshState();
      if (studentPresenceHeartbeatIsDue(lastPresenceHeartbeatAtRef.current, Date.now())) {
        void sendPresence();
      }
    };

    const firstRefresh = window.setTimeout(tick, 0);
    let timer: number | undefined;
    const scheduleRefresh = () => {
      timer = window.setTimeout(() => {
        tick();
        scheduleRefresh();
      }, studentStateRefreshDelayMs());
    };
    scheduleRefresh();

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearTimeout(firstRefresh);
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isAdmitted, refreshState, sendPresence]);

  const participantPoll = useMemo<ParticipantPoll | null>(
    () =>
      activePoll && pollSelection?.pollId === activePoll.id
        ? { ...activePoll, selectedOptionIds: pollSelection.optionIds }
        : null,
    [activePoll, pollSelection],
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isSaving || (activeImage && isImageProcessing) || !sessionIsOpen || !hasSubmissionContent) {
      return;
    }

    setError("");
    setIsSaving(true);

    let finalizeTicket: string | undefined;
    let uploadEtag: string | undefined;
    try {
    if (activeImage && uploadReceipt?.image === activeImage) {
      finalizeTicket = uploadReceipt.finalizeTicket;
      uploadEtag = uploadReceipt.uploadEtag;
      setImageStatus("Saving your response…");
    } else if (activeImage) {
      setImageStatus("Preparing secure upload…");
      const allocation = await fetch(`/api/sessions/${sessionId}/image-upload`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contentType: activeImage.contentType, byteSize: activeImage.blob.size, participantId: pollParticipantId }) });
      const allocated = await allocation.json().catch(() => ({}));
      if (!allocation.ok) { if (allocated.code === SESSION_CAPACITY_ERROR_CODE) setAdmissionStatus("full"); setIsSaving(false); setImageStatus(""); setError(allocated.error ?? "Could not prepare the image upload."); return; }
      setImageStatus("Uploading image… 0%");
      try {
        uploadEtag = await uploadImage(allocated.uploadUrl, activeImage, (percent) => setImageStatus(`Uploading image… ${percent}%`));
      } catch (uploadError) {
        setIsSaving(false); setImageStatus(""); setError(`${uploadError instanceof Error ? uploadError.message : "Could not upload the image."} Your response is still here to retry.`); return;
      }
      if (typeof allocated.finalizeTicket !== "string" || typeof allocated.submissionId !== "string" || !uploadEtag) { setIsSaving(false); setImageStatus(""); setError("The image service returned an incomplete upload receipt."); return; }
      finalizeTicket = allocated.finalizeTicket;
      setUploadReceipt({ image: activeImage, finalizeTicket: allocated.finalizeTicket, uploadEtag, submissionId: allocated.submissionId });
      setImageStatus("Saving your response…");
    }

    const response = await fetch(`/api/sessions/${sessionId}/submissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        drawingData: activeDrawingData,
        gifData: activeGifData,
        studentName,
        text: activeText,
        website,
        participantId: pollParticipantId,
        finalizeTicket,
        uploadEtag,
      }),
    });

    const payload = await response.json();
    setIsSaving(false);
    setImageStatus("");

    if (!response.ok) {
      if (payload.code === SESSION_CAPACITY_ERROR_CODE) setAdmissionStatus("full");
      if (payload.imageReceiptInvalid) setUploadReceipt(null);
      setError(payload.error ?? "Could not save your writing.");
      return;
    }

    setSaved(payload.submission);
    setText("");
    setDrawingData(null);
    setGifData(null);
    setImage(null);
    setUploadReceipt(null);
    setDrawingResetSignal((currentSignal) => currentSignal + 1);
    } catch (reason) {
      setIsSaving(false);
      setImageStatus("");
      setError(`${reason instanceof Error ? reason.message : "Could not save your response."} Your response is still here to retry.`);
    }
  }

  if (admissionStatus !== "admitted") {
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-100 px-5 py-8">
        <section className="w-full max-w-md rounded-md border border-slate-200 bg-white p-6 shadow-sm" aria-live="polite">
          <p className="text-sm font-medium uppercase tracking-[0.18em] text-teal-700">
            Ed.ie
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-normal text-slate-950">
            {admissionStatus === "full" ? "This session is currently full" : "Checking session capacity"}
          </h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">
            {admissionStatus === "full"
              ? "Keep this page open. We’ll let you in automatically when a place becomes available."
              : "Please wait while we reserve your place."}
          </p>
          <button
            className="mt-5 inline-flex h-10 items-center rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 transition hover:border-teal-500 hover:text-teal-800 disabled:cursor-wait disabled:opacity-60"
            disabled={isCheckingCapacity}
            onClick={() => void sendPresence()}
            type="button"
          >
            {isCheckingCapacity ? "Checking…" : "Try again"}
          </button>
        </section>
      </main>
    );
  }

  function handleTextKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !isMarkdownSubmitShortcut({
        ctrlKey: event.ctrlKey,
        isComposing: event.nativeEvent.isComposing,
        key: event.key,
        metaKey: event.metaKey,
      }) ||
      isSaving ||
      !sessionIsOpen ||
      !hasSubmissionContent
    ) {
      return;
    }

    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-6xl px-5 py-8">
      {participantPoll && pollParticipantId ? (
        <ParticipantPollOverlay
          key={participantPoll.id}
          onCapacityReached={() => setAdmissionStatus("full")}
          participantId={pollParticipantId}
          poll={participantPoll}
        />
      ) : null}
      <div className="mb-5 flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium uppercase tracking-[0.18em] text-teal-700">
            Ed.ie
          </p>
          <h1 className="mt-2 text-4xl font-semibold tracking-normal text-slate-950">
            Write a response
          </h1>
        </div>
        <div className="rounded-md border border-slate-200 bg-white px-3 py-2 text-right text-sm shadow-sm">
          <p className="font-medium text-slate-900">{sessionCode}</p>
          <p className="text-slate-500">
            {spaceName ?? (spaceCode ? `${spaceCode} space` : "session")}
          </p>
        </div>
      </div>

      <section className="rounded-md border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-500">Prompt</p>
            {promptUpdatedAt ? (
              <p className="mt-1 rounded-md bg-teal-50 px-2 py-1 text-xs font-medium text-teal-800">
                Updated {promptUpdatedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </p>
            ) : (
              <p className="mt-1 text-xs text-slate-500">Updates automatically</p>
            )}
          </div>
          <SessionTimer
            idleText="No active timer"
            timerEndsAt={currentTimerEndsAt}
            variant="student"
          />
        </div>
        <SubmissionMarkdown
          className="mt-2 text-lg leading-7 text-slate-900"
          imageEmbedsEnabled={imageEmbedsEnabled}
        >
          {currentPrompt}
        </SubmissionMarkdown>
        {currentTimerDurationSeconds > 0 ? (
          <p className="mt-2 text-xs text-slate-500">
            Timer length: {formatTimerSeconds(currentTimerDurationSeconds)}
          </p>
        ) : null}
        {!sessionIsOpen ? (
          <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">
            This session is closed. You can still read the prompt, but new
            submissions are not being accepted.
          </p>
        ) : null}
      </section>

      <section className="mt-5 rounded-md border border-slate-200 bg-white p-5 shadow-sm">
        <label className="text-sm font-semibold text-slate-700" htmlFor="student-name">
          Name
        </label>
        <input
          autoComplete="name"
          className="mt-3 h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-slate-950 outline-none transition focus:border-teal-600 focus:ring-4 focus:ring-teal-100"
          id="student-name"
          maxLength={80}
          placeholder="Anonymous"
          value={studentName}
          onChange={(event) => setStudentName(event.target.value)}
        />
        <p className="mt-2 text-xs leading-5 text-slate-500">
          Optional. Leave blank to submit as Anonymous.
        </p>
      </section>

      <div className="mt-5 grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div>
          <form
            className="rounded-md border border-slate-200 bg-white p-5 shadow-sm"
            onSubmit={handleSubmit}
          >
            {textInputEnabled ? <label className="block text-sm font-semibold text-slate-700" htmlFor="quick-write">
              Your writing
            </label> : null}
            <input
              aria-hidden="true"
              autoComplete="off"
              className="hidden"
              name="website"
              tabIndex={-1}
              value={website}
              onChange={(event) => setWebsite(event.target.value)}
            />
            {textInputEnabled ? (
              <SubmissionMarkdownEditor
                disabled={!sessionIsOpen || isSaving}
                id="quick-write"
                imageEmbedsEnabled={imageEmbedsEnabled}
                maxLength={2000}
                value={text}
                onChange={setText}
                onKeyDown={handleTextKeyDown}
              />
            ) : null}
              {gifInputEnabled ? <GiphyPicker
              disabled={!sessionIsOpen || isSaving}
              gifData={gifData}
              onChange={setGifData}
              /> : null}
              {imageUploadsEnabled && imageInputEnabled ? <ImageUploadPanel disabled={!sessionIsOpen || isSaving} image={image} onChange={(nextImage) => { setUploadReceipt(null); setImage(nextImage); }} onProcessingChange={setIsImageProcessing} /> : null}
              {imageStatus ? <p className="mt-2 text-sm text-slate-600">{imageStatus}</p> : null}
            {drawingInputEnabled ? <DrawingPad
              disabled={!sessionIsOpen || isSaving}
              key={drawingResetSignal}
              onChange={setDrawingData}
            /> : null}
            {!textInputEnabled && !gifInputEnabled && !drawingInputEnabled && !(imageUploadsEnabled && imageInputEnabled) ? <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Response inputs are currently disabled by your teacher.</p> : null}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <p className={`text-sm ${remaining < 100 ? "text-amber-700" : "text-slate-500"}`}>
                {remaining} characters remaining
              </p>
              <button
                className="inline-flex h-11 items-center justify-center rounded-md bg-amber-300 px-5 text-base font-semibold text-slate-950 transition hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={isSaving || Boolean(activeImage && isImageProcessing) || !sessionIsOpen || !hasSubmissionContent}
                type="submit"
              >
                {activeImage && isImageProcessing ? "Preparing image..." : isSaving ? "Submitting..." : "Submit (Ctrl/Cmd+Enter)"}
              </button>
            </div>
            {error ? (
              <p className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-800" role="alert">
                {error}
              </p>
            ) : null}
          </form>

          {saved ? (
            <aside className="mt-5 rounded-md border border-teal-200 bg-teal-50 p-4 text-teal-950" role="status">
              <p className="font-semibold">Saved. Thanks.</p>
              <p className="mt-1 text-sm">
                Submitted at {new Date(saved.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.
              </p>
            </aside>
          ) : null}
        </div>

        <GroupQuestionsPanel
          canAsk={sessionIsOpen}
          canVote={sessionIsOpen}
          className="lg:sticky lg:top-5"
          onCapacityReached={() => setAdmissionStatus("full")}
          participantId={pollParticipantId}
          sessionCode={sessionId}
          studentName={studentName}
        />
      </div>
    </main>
  );
}
