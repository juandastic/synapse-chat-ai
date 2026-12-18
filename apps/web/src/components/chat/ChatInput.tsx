import {
  useState,
  useRef,
  useCallback,
  useEffect,
  KeyboardEvent,
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
} from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@synapse/backend/api";
import {
  CHAT_MODELS,
  MAX_MESSAGE_LENGTH,
  MAX_PDF_BYTES,
  DEFAULT_CHAT_MODEL,
  getChatModel,
  type ChatModelOption,
} from "@synapse/backend/chatModels";
import { cn } from "@/lib/utils";
import { Send, Paperclip, FileText, X, Loader2 } from "lucide-react";
import { useChatContext } from "@/contexts/useChatContext";
import { useUploadFile } from "@convex-dev/r2/react";
import { useStreamResponse } from "@/hooks/useStreamResponse";
import { useTranslation } from "react-i18next";
import { appendTranscript } from "@synapse/backend/audio";
import { VoiceDictation } from "./VoiceDictation";

const MAX_IMAGES = 4;
const ACCEPTED_IMAGE_TYPES = "image/jpeg,image/png,image/gif,image/webp";
const ALLOWED_TYPES = new Set(ACCEPTED_IMAGE_TYPES.split(","));
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
function isPdf(file: File) {
  return (
    file.type === "application/pdf" || (!file.type && /\.pdf$/i.test(file.name))
  );
}

interface ImagePreview {
  file: File;
  previewUrl: string;
  id: string;
}

export function ChatInput() {
  const [pdf, setPdf] = useState<File | null>(null);
  const generatePdfUpload = useMutation(api.r2.generatePdfUploadUrl);
  const [content, setContent] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [isSavingModel, setIsSavingModel] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [images, setImages] = useState<ImagePreview[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewUrls = useRef(new Set<string>());
  const releasePreview = useCallback((url: string) => {
    URL.revokeObjectURL(url);
    previewUrls.current.delete(url);
  }, []);

  const { isGenerating, threadId, startStreaming } = useChatContext();
  const sendMessage = useMutation(api.messages.send);
  const saveChatModel = useMutation(api.users.setChatModel);
  const chatSettings = useQuery(api.users.getChatSettings);
  const selectedModelId = chatSettings?.model ?? DEFAULT_CHAT_MODEL.id;
  const uploadFile = useUploadFile(api.r2);
  const streamResponse = useStreamResponse();
  const usageStatus = useQuery(api.usageLimits.getUsageStatus);
  const capabilities = useQuery(api.messages.getModelCapabilities, {
    threadId,
  });
  const availableModels: readonly ChatModelOption[] = chatSettings?.models
    ?.length
    ? chatSettings.models
    : CHAT_MODELS;
  const selectedModel: ChatModelOption =
    chatSettings?.selectedModel ??
    availableModels.find((model) => model.id === selectedModelId) ??
    (() => {
      try {
        return getChatModel(selectedModelId);
      } catch {
        return availableModels[0] ?? DEFAULT_CHAT_MODEL;
      }
    })();
  const needsVision = images.length > 0 || capabilities?.hasImages === true;
  const pdfMismatch = !!pdf && capabilities?.acceptsPdf === false;
  const incompatibleModel =
    pdfMismatch || (needsVision && !selectedModel.images);
  const { t } = useTranslation("chat");

  // Usage limits
  const msgLimit = usageStatus?.dailyMessages;
  const isUnlimited = msgLimit?.limit === -1;
  const isAtLimit =
    !isUnlimited && msgLimit != null && msgLimit.used >= msgLimit.limit;
  const usagePercent =
    !isUnlimited && msgLimit ? msgLimit.used / msgLimit.limit : 0;

  const handleSelectModel = async (model: string) => {
    setIsSavingModel(true);
    setError(null);
    try {
      await saveChatModel({ model });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("modelSelector.saveFailed"),
      );
    } finally {
      setIsSavingModel(false);
    }
  };

  // Cleanup on unmount only (not on every images change)
  useEffect(() => {
    const urls = previewUrls.current;
    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 768px)");
    const updateMobileState = () => setIsMobileViewport(mediaQuery.matches);
    updateMobileState();

    mediaQuery.addEventListener("change", updateMobileState);
    return () => mediaQuery.removeEventListener("change", updateMobileState);
  }, []);

  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = "auto";
      textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }
  }, []);

  const addFiles = useCallback(
    (files: File[]) => {
      if (isSubmitting) return;
      const documents = files.filter(isPdf);
      if (documents.length) {
        const file = documents[0];
        if (documents.length > 1 || pdf) {
          setError(t("chatInput.pdfLimit"));
          return;
        }
        if (!file.size || file.size > MAX_PDF_BYTES) {
          setError(t("chatInput.pdfInvalid"));
          return;
        }
        setError(null);
        setPdf(file);
      }
      const imageFiles = files.filter((f) => ALLOWED_TYPES.has(f.type));
      if (imageFiles.length === 0) return;

      const validImages: ImagePreview[] = [];
      let sizeError: string | null = null;

      for (const file of imageFiles) {
        if (validImages.length >= MAX_IMAGES) break;

        if (file.size > MAX_FILE_SIZE) {
          sizeError = t("chatInput.fileSizeExceeded", { filename: file.name });
          continue;
        }

        const previewUrl = URL.createObjectURL(file);
        previewUrls.current.add(previewUrl);
        validImages.push({
          file,
          previewUrl,
          id: `${Date.now()}-${validImages.length}-${file.name}`,
        });
      }

      if (sizeError) {
        setError(sizeError);
      }

      if (validImages.length > 0) {
        setImages((prev) => {
          const remaining = MAX_IMAGES - prev.length;
          if (remaining <= 0) {
            validImages.forEach((img) => releasePreview(img.previewUrl));
            return prev;
          }
          const toAdd = validImages.slice(0, remaining);
          validImages
            .slice(remaining)
            .forEach((img) => releasePreview(img.previewUrl));
          return [...prev, ...toAdd];
        });
      }
    },
    [t, releasePreview, pdf, isSubmitting],
  );

  const handleAddFiles = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => {
      const fileList = e.target.files;
      if (!fileList || fileList.length === 0) return;

      const filesArray = Array.from(fileList);
      e.target.value = ""; // allow re-selecting same file
      addFiles(filesArray);
    },
    [addFiles],
  );

  const handleRemoveImage = useCallback(
    (id: string) => {
      setImages((prev) => {
        const removed = prev.find((img) => img.id === id);
        if (removed) {
          releasePreview(removed.previewUrl);
        }
        return prev.filter((img) => img.id !== id);
      });
    },
    [releasePreview],
  );

  const trimmedContent = content.trim();
  const tooLong = trimmedContent.length > MAX_MESSAGE_LENGTH;
  const characterCount =
    trimmedContent.length > 0 &&
    t(tooLong ? "chatInput.tooLong" : "chatInput.characterCount", {
      length: trimmedContent.length,
      limit: MAX_MESSAGE_LENGTH,
    });

  const handleSubmit = useCallback(async () => {
    const hasImages = images.length > 0;

    if (tooLong || (!trimmedContent && !hasImages && !pdf)) return;
    if (
      isSubmitting ||
      isSavingModel ||
      isGenerating ||
      isAtLimit ||
      voiceBusy ||
      incompatibleModel
    )
      return;

    setIsSubmitting(true);
    setError(null);

    const savedContent = content;
    setPdf(null);
    const savedImages = [...images];

    // Optimistic clear — restored on error
    setContent("");
    setImages([]);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }

    try {
      let attachment;
      if (pdf) {
        setIsUploading(true);
        const { key, url } = await generatePdfUpload({});
        const response = await fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: pdf,
        });
        if (!response.ok) throw new Error(t("chatInput.pdfUploadFailed"));
        attachment = {
          key,
          name: (pdf.name.trim() || "document.pdf").slice(0, 255),
        };
        setIsUploading(false);
      }
      let imageKeys: string[] | undefined;
      if (hasImages) {
        setIsUploading(true);
        const uploadPromises = savedImages.map((img) => uploadFile(img.file));
        imageKeys = await Promise.all(uploadPromises);
        setIsUploading(false);
      }

      const result = await sendMessage({
        threadId,
        content: trimmedContent,
        ...(attachment && { pdf: attachment }),
        ...(imageKeys && imageKeys.length > 0 ? { imageKeys } : {}),
      });

      savedImages.forEach((img) => releasePreview(img.previewUrl));
      startStreaming(result.assistantMessageId);
      void streamResponse(result.assistantMessageId, result.sessionId);
    } catch (err) {
      setPdf(pdf);
      setContent(savedContent);
      setImages(savedImages);
      setIsUploading(false);
      const message =
        err instanceof Error ? err.message : "Failed to send message";
      setError(message);
      console.error("[ChatInput] Failed to send message:", err);
    } finally {
      setIsSubmitting(false);
      textareaRef.current?.focus();
    }
  }, [
    content,
    trimmedContent,
    tooLong,
    pdf,
    generatePdfUpload,
    images,
    isSubmitting,
    isSavingModel,
    isGenerating,
    isAtLimit,
    voiceBusy,
    incompatibleModel,
    releasePreview,
    sendMessage,
    threadId,
    uploadFile,
    t,
    startStreaming,
    streamResponse,
  ]);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if (!isMobileViewport && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void handleSubmit();
      }
    },
    [handleSubmit, isMobileViewport],
  );

  const openFilePicker = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = e.clipboardData?.files;
      if (!files?.length) return;

      const attachments = Array.from(files).filter(
        (f) => ALLOWED_TYPES.has(f.type) || isPdf(f),
      );
      if (attachments.length > 0) {
        e.preventDefault();
        addFiles(attachments);
      }
    },
    [addFiles],
  );

  const dragCounterRef = useRef(0);

  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setIsDragging(false);

      const files = e.dataTransfer?.files;
      if (!files?.length) return;

      addFiles(Array.from(files));
    },
    [addFiles],
  );

  const baseDisabled =
    isSubmitting || isSavingModel || isGenerating || isAtLimit;
  const isDisabled = baseDisabled || voiceBusy;
  const canSubmit =
    !tooLong &&
    (trimmedContent.length > 0 || images.length > 0 || !!pdf) &&
    !isDisabled &&
    !incompatibleModel;
  const canAttach = (images.length < MAX_IMAGES || !pdf) && !isDisabled;

  return (
    <div className="mx-auto max-w-3xl px-4 py-4">
      <div
        className={cn(
          "relative rounded-2xl border border-border/50 bg-card shadow-sm transition-shadow focus-within:shadow-md focus-within:border-primary/20",
          isDragging && "ring-2 ring-primary/30",
        )}
        onDragOver={handleDragOver}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Hidden via size/opacity (not display:none) for mobile Safari .click() compat */}
        <input
          ref={fileInputRef}
          type="file"
          accept={`${ACCEPTED_IMAGE_TYPES},application/pdf,.pdf`}
          multiple
          aria-label={t("chatInput.attachImages")}
          className="absolute h-0 w-0 overflow-hidden opacity-0"
          onChange={handleAddFiles}
          tabIndex={-1}
        />

        <div className="px-2 pt-2">
          <textarea
            ref={textareaRef}
            value={content}
            onChange={(e) => {
              setContent(e.target.value);
              if (error) setError(null);
              adjustTextareaHeight();
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={
              isGenerating
                ? t("chatInput.waitingForResponse")
                : t("chatInput.placeholder")
            }
            disabled={isDisabled}
            rows={1}
            className={cn(
              "max-h-[200px] min-h-[44px] w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-relaxed placeholder:text-muted-foreground/50 focus:outline-none disabled:opacity-50",
              isDisabled && "cursor-not-allowed",
            )}
          />
        </div>

        <VoiceDictation
          key={threadId}
          disabled={baseDisabled}
          onTranscript={(text) => {
            setContent((draft) => appendTranscript(draft, text));
            requestAnimationFrame(adjustTextareaHeight);
          }}
          onBusyChange={setVoiceBusy}
        />

        {pdf && (
          <div className="mx-4 mb-2 flex w-fit max-w-[calc(100%-2rem)] items-center gap-3 rounded-xl border border-border bg-muted/40 px-3 py-2">
            <FileText className="h-5 w-5 shrink-0 text-primary" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{pdf.name}</p>
              <p className="text-xs text-muted-foreground">
                {t("chatInput.pdfTurn")}
              </p>
            </div>
            <button
              className="rounded-full p-1 text-muted-foreground hover:bg-muted"
              aria-label={t("chatInput.removePdf")}
              onClick={() => {
                setPdf(null);
                setError(null);
              }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}
        {images.length > 0 && (
          <div className="flex gap-2 overflow-x-auto px-4 py-2">
            {images.map((img) => (
              <div
                key={img.id}
                className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border/50"
              >
                <img
                  src={img.previewUrl}
                  alt={t("chatInput.attachmentPreview")}
                  className="h-full w-full object-cover"
                />
                <button
                  onClick={() => handleRemoveImage(img.id)}
                  className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-destructive text-destructive-foreground opacity-0 shadow-sm transition-opacity group-hover:opacity-100"
                  aria-label={t("chatInput.removeImage")}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between px-2 pb-2">
          <div className="flex items-center gap-1">
            <button
              onClick={openFilePicker}
              disabled={!canAttach}
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                canAttach
                  ? "text-muted-foreground hover:bg-muted hover:text-foreground"
                  : "text-muted-foreground/30 cursor-not-allowed",
              )}
              aria-label={t("chatInput.attachImages")}
              title={
                canAttach
                  ? t("chatInput.attachImages")
                  : t("chatInput.maxImages", { count: MAX_IMAGES })
              }
            >
              <Paperclip className="h-5 w-5" />
            </button>

            {chatSettings?.modelSelectorEnabled && (
              <select
                aria-label={t("modelSelector.label")}
                title={t("modelSelector.nextTurn")}
                value={selectedModelId}
                onChange={(event) => void handleSelectModel(event.target.value)}
                disabled={isDisabled}
                className="h-9 max-w-[210px] rounded-lg border-0 bg-transparent px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                {!availableModels.some(
                  (model) => model.id === selectedModelId,
                ) && (
                  <option value={selectedModel.id} disabled>
                    {selectedModel.name}
                  </option>
                )}
                {availableModels
                  .filter((model) => model.provider === "vertex")
                  .map((model) => (
                    <option
                      key={model.id}
                      value={model.id}
                      className="bg-popover text-popover-foreground"
                    >
                      {model.name}
                    </option>
                  ))}
                <optgroup
                  label="OpenRouter"
                  className="bg-popover text-popover-foreground"
                >
                  {availableModels
                    .filter((model) => model.provider === "openrouter")
                    .map((model) => (
                      <option
                        key={model.id}
                        value={model.id}
                        disabled={needsVision && !model.images}
                      >
                        {model.name} ·{" "}
                        {model.reasoning === "high"
                          ? "High"
                          : model.reasoning === "thinking"
                            ? "Thinking"
                            : model.reasoning.charAt(0).toUpperCase() +
                              model.reasoning.slice(1)}
                      </option>
                    ))}
                </optgroup>
              </select>
            )}

            {images.length > 0 && (
              <span className="text-xs text-muted-foreground/60">
                {images.length}/{MAX_IMAGES}
              </span>
            )}
          </div>

          <button
            onClick={handleSubmit}
            disabled={!canSubmit}
            className={cn(
              "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-all",
              canSubmit
                ? "bg-primary text-primary-foreground shadow-sm hover:bg-primary/90 active:scale-95"
                : "bg-muted text-muted-foreground cursor-not-allowed",
            )}
            aria-label={t("chatInput.sendMessage")}
          >
            {isUploading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isSubmitting || isGenerating ? (
              <div className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {characterCount && (
        <p
          className={cn(
            "mt-2 text-center text-xs tabular-nums",
            tooLong ? "text-destructive" : "text-muted-foreground",
          )}
          role={tooLong ? "alert" : undefined}
        >
          {characterCount}
        </p>
      )}
      {error && (
        <p className="mt-2 text-center text-xs text-destructive" role="alert">
          {error}
        </p>
      )}
      {incompatibleModel && (
        <p
          className={cn(
            "mt-2 text-center text-xs",
            incompatibleModel ? "text-destructive" : "text-muted-foreground",
          )}
          role={incompatibleModel ? "alert" : undefined}
        >
          {t(
            pdfMismatch
              ? "chatInput.pdfMismatch"
              : "modelSelector.imagesNotice",
          )}
        </p>
      )}

      {/* Usage indicator — hidden for unlimited plans */}
      {!isUnlimited &&
        msgLimit != null &&
        (isAtLimit ? (
          <div className="mt-2 text-center text-xs space-y-1">
            <p className="text-destructive font-medium">
              {t("chatInput.dailyLimitReached", { limit: msgLimit.limit })}
            </p>
            <p className="text-muted-foreground/60">
              {t("chatInput.resetInfo", { info: usageStatus?.resetInfo })}{" "}
              <a
                href={usageStatus?.contactInfo.x}
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-foreground transition-colors"
              >
                x.com/juandastic
              </a>{" "}
              {t("chatInput.or")}{" "}
              <a
                href={`mailto:${usageStatus?.contactInfo.email}`}
                className="underline hover:text-foreground transition-colors"
              >
                {usageStatus?.contactInfo.email}
              </a>
            </p>
          </div>
        ) : (
          <p
            className={cn(
              "mt-2 text-center text-xs",
              usagePercent >= 0.8
                ? "text-amber-500"
                : "text-muted-foreground/60",
            )}
          >
            {t("chatInput.messagesUsage", {
              used: msgLimit.used,
              limit: msgLimit.limit,
            })}
          </p>
        ))}

      <p className="mt-2 text-center text-xs text-muted-foreground/60">
        {isMobileViewport
          ? t("chatInput.mobileHint")
          : t("chatInput.desktopHint")}
      </p>
    </div>
  );
}
