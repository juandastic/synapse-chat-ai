import { useCallback, useMemo, useState } from "react";
import { View, Text, StyleSheet, Pressable, Alert } from "react-native";
import { useTranslation } from "react-i18next";
import { useMutation } from "convex/react";
import { usePostHog } from "posthog-react-native";
import { api } from "@synapse/backend/api";
import { Doc } from "@synapse/backend/dataModel";
import * as Clipboard from "expo-clipboard";
import { impactFeedback, successFeedback } from "../lib/haptics";
import { Copy, Pencil, RotateCcw, Trash2, Flag } from "lucide-react-native";

import { useColors } from "../contexts/ThemeContext";
import { useChatContext } from "../contexts/useChatContext";
import { useStreamResponse } from "../hooks/useStreamResponse";
import { captureError } from "../lib/analytics";

interface MessageActionsProps {
  message: Doc<"messages">;
  onClose: () => void;
}

export function MessageActions({ message, onClose }: MessageActionsProps) {
  const { t, i18n } = useTranslation("chat");
  const colors = useColors();
  const isUser = message.role === "user";
  const deleteMessage = useMutation(api.messages.deleteMessage);
  const resendMessage = useMutation(api.messages.resend);
  const { messages, isGenerating, startStreaming, beginEditing } =
    useChatContext();
  const streamResponse = useStreamResponse();
  const posthog = usePostHog();
  const [isRetrying, setIsRetrying] = useState(false);
  const [reported, setReported] = useState(false);

  const editableMessage = useMemo(() => {
    const messageIndex = messages?.findIndex(
      (item) => item._id === message._id,
    );
    if (messageIndex === undefined || messageIndex < 0 || !messages) {
      return null;
    }

    const candidate = isUser ? message : messages[messageIndex - 1];
    const lastUserMessage = messages[messages.length - 2];
    const lastAssistantMessage = messages[messages.length - 1];
    const isLatestCompletedPair =
      candidate?.role === "user" &&
      candidate._id === lastUserMessage?._id &&
      lastAssistantMessage?.role === "assistant" &&
      lastAssistantMessage.completedAt !== undefined;
    const hasImages = (candidate?.imageKeys?.length ?? 0) > 0;

    return isLatestCompletedPair && !hasImages && !candidate?.pdf
      ? candidate
      : null;
  }, [isUser, message, messages]);

  const handleReport = useCallback(() => {
    if (reported) return;
    successFeedback();
    posthog?.capture("message_reported", {
      thread_id: message.threadId,
      message_id: message._id,
      message_role: message.role,
      source: "mobile",
    });
    setReported(true);
    Alert.alert(
      i18n.language === "es" ? "Reportado" : "Reported",
      i18n.language === "es"
        ? "Gracias por el feedback."
        : "Thanks for the feedback.",
    );
    onClose();
  }, [
    reported,
    posthog,
    message._id,
    message.threadId,
    message.role,
    i18n.language,
    onClose,
  ]);

  const handleCopy = useCallback(async () => {
    try {
      await Clipboard.setStringAsync(message.content);
      successFeedback();
      onClose();
    } catch (err) {
      captureError(err, { source: "message_copy" });
      Alert.alert(
        t("messageItem.copyFailedTitle"),
        t("messageItem.copyFailedDescription"),
      );
    }
  }, [message.content, onClose, t]);

  const handleEdit = useCallback(() => {
    if (!editableMessage || isGenerating) return;
    impactFeedback("light");
    beginEditing(editableMessage);
    onClose();
  }, [beginEditing, editableMessage, isGenerating, onClose]);

  const handleRetry = useCallback(async () => {
    if (isRetrying || isGenerating) return;
    setIsRetrying(true);
    impactFeedback("medium");
    onClose();
    try {
      const result = await resendMessage({ userMessageId: message._id });
      startStreaming(result.assistantMessageId);
      void streamResponse(result.assistantMessageId, result.sessionId);
    } catch (err) {
      console.error("[MessageActions] Failed to retry:", err);
      captureError(err, { source: "message_retry" });
    } finally {
      setIsRetrying(false);
    }
  }, [
    isRetrying,
    isGenerating,
    resendMessage,
    message._id,
    startStreaming,
    streamResponse,
    onClose,
  ]);

  const handleDelete = useCallback(() => {
    impactFeedback("medium");
    onClose();
    Alert.alert(
      t("messageItem.confirmDeleteTitle"),
      t("messageItem.confirmDeleteDescription"),
      [
        { text: t("messageItem.cancel"), style: "cancel" },
        {
          text: t("messageItem.delete"),
          style: "destructive",
          onPress: async () => {
            try {
              await deleteMessage({ messageId: message._id });
            } catch (err) {
              console.error("[MessageActions] Failed to delete:", err);
              captureError(err, { source: "message_delete" });
            }
          },
        },
      ],
    );
  }, [deleteMessage, message._id, onClose, t]);

  const s = useMemo(
    () =>
      StyleSheet.create({
        container: {
          paddingHorizontal: 16,
          paddingBottom: 16,
        },
        handle: {
          width: 36,
          height: 4,
          borderRadius: 2,
          backgroundColor: colors.rule,
          alignSelf: "center",
          marginBottom: 16,
        },
        actionRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 14,
          paddingVertical: 14,
          paddingHorizontal: 8,
          borderRadius: 10,
        },
        actionRowPressed: {
          backgroundColor: colors.accentLight,
        },
        actionRowDisabled: {
          opacity: 0.4,
        },
        actionLabel: {
          fontSize: 16,
          color: colors.ink,
        },
        actionLabelDestructive: {
          color: colors.error,
        },
        separator: {
          height: 1,
          backgroundColor: colors.rule,
          marginVertical: 4,
        },
      }),
    [colors],
  );

  return (
    <View style={s.container}>
      <View style={s.handle} />

      {message.content.length > 0 && (
        <ActionRow
          icon={Copy}
          label={t("messageItem.copyFullMessage")}
          onPress={handleCopy}
          colors={colors}
          s={s}
        />
      )}

      {editableMessage && (
        <ActionRow
          icon={Pencil}
          label={t("messageItem.edit")}
          onPress={handleEdit}
          disabled={isGenerating}
          colors={colors}
          s={s}
        />
      )}

      {isUser && (
        <ActionRow
          icon={RotateCcw}
          label={t("messageItem.retry")}
          onPress={handleRetry}
          disabled={isRetrying || isGenerating}
          colors={colors}
          s={s}
        />
      )}

      {!isUser && (
        <ActionRow
          icon={Flag}
          label={reportLabel(i18n.language, reported)}
          onPress={handleReport}
          disabled={reported}
          colors={colors}
          s={s}
        />
      )}

      <View style={s.separator} />

      <ActionRow
        icon={Trash2}
        label={t("messageItem.delete")}
        onPress={handleDelete}
        destructive
        colors={colors}
        s={s}
      />
    </View>
  );
}

function reportLabel(language: string, reported: boolean): string {
  const isEs = language === "es";
  if (reported) return isEs ? "Reportado" : "Reported";
  return isEs ? "Reportar" : "Report";
}

function ActionRow({
  icon: Icon,
  label,
  onPress,
  destructive = false,
  disabled = false,
  colors,
  s,
}: {
  icon: typeof Copy;
  label: string;
  onPress: () => void;
  destructive?: boolean;
  disabled?: boolean;
  colors: ReturnType<typeof useColors>;
  s: Record<string, object>;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        s.actionRow,
        pressed && s.actionRowPressed,
        disabled && s.actionRowDisabled,
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
    >
      <Icon size={20} color={destructive ? colors.error : colors.ink} />
      <Text style={[s.actionLabel, destructive && s.actionLabelDestructive]}>
        {label}
      </Text>
    </Pressable>
  );
}
