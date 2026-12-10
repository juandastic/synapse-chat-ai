import { memo, useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { api } from "@synapse/backend/api";
import type { Doc } from "@synapse/backend/dataModel";
import { cn } from "@/lib/utils";

type MessageFeedbackData = Doc<"messages">["feedback"];

interface MessageFeedbackButtonsProps {
  messageId: Doc<"messages">["_id"];
  feedback?: MessageFeedbackData;
  isPanelOpen: boolean;
  onOpenPanel: () => void;
  onClosePanel: () => void;
}

export const MessageFeedbackButtons = memo(function MessageFeedbackButtons({
  messageId,
  feedback,
  isPanelOpen,
  onOpenPanel,
  onClosePanel,
}: MessageFeedbackButtonsProps) {
  const { t } = useTranslation("chat");
  const setFeedback = useMutation(api.messages.setFeedback);
  const [isSaving, setIsSaving] = useState(false);

  const rating = feedback?.rating;
  const hasDetails = Boolean(feedback?.note || feedback?.tags?.length);

  const handleRate = useCallback(
    async (next: "up" | "down") => {
      if (isSaving) return;
      const isClearing = rating === next;
      setIsSaving(true);
      try {
        if (isClearing) {
          onClosePanel();
          await setFeedback({
            messageId,
            rating: null,
            surface: "web",
          });
        } else {
          if (next === "down") {
            onOpenPanel();
          } else {
            onClosePanel();
          }
          await setFeedback({
            messageId,
            rating: next,
            surface: "web",
          });
        }
      } catch (error) {
        console.error("[MessageFeedback] Failed to save rating:", error);
        if (next === "down" && !isClearing) {
          onClosePanel();
        }
        toast.error(t("feedback.saveFailed"));
      } finally {
        setIsSaving(false);
      }
    },
    [isSaving, messageId, onClosePanel, onOpenPanel, rating, setFeedback, t],
  );

  return (
    <div className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => {
          void handleRate("up");
        }}
        disabled={isSaving}
        aria-pressed={rating === "up"}
        aria-label={
          rating === "up"
            ? t("feedback.removeFeedback")
            : t("feedback.thumbsUp")
        }
        title={
          rating === "up"
            ? t("feedback.removeFeedback")
            : t("feedback.thumbsUp")
        }
        className={cn(
          "inline-flex items-center justify-center rounded px-1 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          rating === "up"
            ? "bg-primary/15 text-primary"
            : "hover:bg-muted-foreground/10",
        )}
      >
        <ThumbIcon direction="up" filled={rating === "up"} />
      </button>

      <button
        type="button"
        onClick={() => {
          void handleRate("down");
        }}
        disabled={isSaving}
        aria-pressed={rating === "down"}
        aria-label={
          rating === "down"
            ? t("feedback.removeFeedback")
            : t("feedback.thumbsDown")
        }
        title={
          rating === "down"
            ? t("feedback.removeFeedback")
            : t("feedback.thumbsDown")
        }
        className={cn(
          "inline-flex items-center justify-center rounded px-1 py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          rating === "down"
            ? "bg-primary/15 text-primary"
            : "hover:bg-muted-foreground/10",
        )}
      >
        <ThumbIcon direction="down" filled={rating === "down"} />
      </button>

      {rating === "down" && !isPanelOpen && (
        <button
          type="button"
          onClick={onOpenPanel}
          className={cn(
            "ml-0.5 rounded-full px-2 py-0.5 text-[10px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            hasDetails
              ? "bg-primary/10 text-primary hover:bg-primary/20"
              : "border border-dashed border-border text-muted-foreground hover:border-primary/40 hover:text-foreground",
          )}
        >
          {hasDetails ? t("feedback.editNote") : t("feedback.addNote")}
        </button>
      )}
    </div>
  );
});

interface MessageFeedbackPanelProps {
  messageId: Doc<"messages">["_id"];
  initialTags?: string[];
  initialNote?: string;
  onClose: () => void;
}

export const MessageFeedbackPanel = memo(function MessageFeedbackPanel({
  messageId,
  initialTags,
  initialNote,
  onClose,
}: MessageFeedbackPanelProps) {
  const { t } = useTranslation("chat");
  const setFeedback = useMutation(api.messages.setFeedback);
  const [selectedTags, setSelectedTags] = useState<string[]>(
    () => initialTags ?? [],
  );
  const [note, setNote] = useState(() => initialNote ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const rawTags = t("feedback.tags", { returnObjects: true });
  const quickTags = Array.isArray(rawTags)
    ? rawTags.filter((item): item is string => typeof item === "string")
    : [];

  const toggleTag = useCallback((tag: string) => {
    setSelectedTags((current) =>
      current.includes(tag)
        ? current.filter((item) => item !== tag)
        : [...current, tag],
    );
  }, []);

  const handleSave = useCallback(async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await setFeedback({
        messageId,
        rating: "down",
        tags: selectedTags,
        note,
        surface: "web",
      });
      if (selectedTags.length > 0 || note.trim().length > 0) {
        toast.success(t("feedback.savedToast"));
      }
      onClose();
    } catch (error) {
      console.error("[MessageFeedbackPanel] Failed to save details:", error);
      toast.error(t("feedback.saveFailed"));
    } finally {
      setIsSubmitting(false);
    }
  }, [isSubmitting, messageId, note, onClose, selectedTags, setFeedback, t]);

  return (
    <div
      role="region"
      aria-label={t("feedback.savedDownHint")}
      className="mt-2 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-sm"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("feedback.savedDownHint")}
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("feedback.close")}
          className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <svg
            className="h-3.5 w-3.5"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      </div>

      {quickTags.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {quickTags.map((tag) => {
            const active = selectedTags.includes(tag);
            return (
              <button
                key={tag}
                type="button"
                onClick={() => toggleTag(tag)}
                aria-pressed={active}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  active
                    ? "border-primary bg-primary/10 font-medium text-primary"
                    : "border-border bg-background/60 text-muted-foreground hover:border-primary/40 hover:text-foreground",
                )}
              >
                {tag}
              </button>
            );
          })}
        </div>
      )}

      <textarea
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder={t("feedback.placeholder")}
        rows={2}
        maxLength={2000}
        className="w-full resize-none rounded-lg border border-input bg-background px-2.5 py-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />

      <div className="mt-2 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={isSubmitting}
          className="rounded-lg px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {t("feedback.skip")}
        </button>
        <button
          type="button"
          onClick={() => {
            void handleSave();
          }}
          disabled={isSubmitting}
          className="rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {isSubmitting ? t("feedback.saving") : t("feedback.save")}
        </button>
      </div>
    </div>
  );
});

function ThumbIcon({
  direction,
  filled,
}: {
  direction: "up" | "down";
  filled: boolean;
}) {
  return (
    <svg
      className={cn("h-3 w-3", direction === "down" && "rotate-180")}
      fill={filled ? "currentColor" : "none"}
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M14 9V5a3 3 0 00-3-3l-4 9v11h11.28a2 2 0 002-1.7l1.38-9a2 2 0 00-2-2.3H14zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3"
      />
    </svg>
  );
}
