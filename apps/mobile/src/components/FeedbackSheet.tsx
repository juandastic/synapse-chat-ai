import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useMutation } from "convex/react";
import { useTranslation } from "react-i18next";
import { api } from "@synapse/backend/api";
import type { Doc } from "@synapse/backend/dataModel";

import { useColors } from "../contexts/ThemeContext";
import { captureError } from "../lib/analytics";
import { impactFeedback, successFeedback } from "../lib/haptics";
import { SlideUpModal } from "./SlideUpModal";

interface FeedbackSheetProps {
  message: Doc<"messages"> | null;
  onClose: () => void;
}

export function FeedbackSheet({ message, onClose }: FeedbackSheetProps) {
  const { t } = useTranslation("chat");
  const colors = useColors();
  const setFeedback = useMutation(api.messages.setFeedback);

  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<TextInput>(null);

  const revealNote = useCallback(() => {
    if (inputRef.current?.isFocused()) {
      scrollRef.current?.scrollToEnd({ animated: false });
    }
  }, []);

  const messageId = message?._id;
  useEffect(() => {
    if (!message) return;
    setSelectedTags(message.feedback?.tags ?? []);
    setNote(message.feedback?.note ?? "");
    setIsSaving(false);
    // Re-initialize only when opening for a new message, not on live patch updates while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messageId]);

  const rawTags = t("feedback.tags", { returnObjects: true });
  const quickTags = useMemo(
    () =>
      Array.isArray(rawTags)
        ? rawTags.filter((item): item is string => typeof item === "string")
        : [],
    [rawTags],
  );

  const toggleTag = useCallback((tag: string) => {
    impactFeedback("light");
    setSelectedTags((current) =>
      current.includes(tag)
        ? current.filter((item) => item !== tag)
        : [...current, tag],
    );
  }, []);

  const handleSave = useCallback(async () => {
    if (!message || isSaving) return;
    setIsSaving(true);
    try {
      await setFeedback({
        messageId: message._id,
        rating: "down",
        tags: selectedTags,
        note,
        surface: "mobile",
      });
      successFeedback();
      onClose();
    } catch (error) {
      console.error("[FeedbackSheet] Failed to save feedback details:", error);
      captureError(error, { source: "message_feedback_details" });
      Alert.alert(t("feedback.saveFailed"));
    } finally {
      setIsSaving(false);
    }
  }, [isSaving, message, note, onClose, selectedTags, setFeedback, t]);

  const s = useMemo(
    () =>
      StyleSheet.create({
        viewport: {
          flex: 1,
          justifyContent: "flex-end",
        },
        sheet: {
          flexGrow: 0,
          flexShrink: 1,
          backgroundColor: colors.paper,
          borderTopLeftRadius: 20,
          borderTopRightRadius: 20,
          borderTopWidth: 1,
          borderColor: colors.rule,
        },
        content: {
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: Platform.OS === "ios" ? 32 : 20,
        },
        handle: {
          width: 36,
          height: 4,
          borderRadius: 2,
          backgroundColor: colors.rule,
          alignSelf: "center",
          marginBottom: 14,
        },
        title: {
          fontSize: 17,
          fontWeight: "600",
          color: colors.ink,
        },
        badge: {
          alignSelf: "flex-start",
          marginTop: 6,
          marginBottom: 14,
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: colors.accentLight,
        },
        badgeText: {
          fontSize: 12,
          color: colors.accent,
          fontWeight: "500",
        },
        chipsRow: {
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 8,
          marginBottom: 12,
        },
        chip: {
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: colors.rule,
          backgroundColor: colors.card,
        },
        chipSelected: {
          borderColor: colors.primary,
          backgroundColor: colors.accentLight,
        },
        chipText: {
          fontSize: 13,
          color: colors.inkMuted,
        },
        chipTextSelected: {
          color: colors.primary,
          fontWeight: "600",
        },
        input: {
          minHeight: 72,
          maxHeight: 120,
          borderWidth: 1,
          borderColor: colors.rule,
          borderRadius: 12,
          backgroundColor: colors.card,
          paddingHorizontal: 12,
          paddingVertical: 10,
          fontSize: 14,
          color: colors.ink,
          textAlignVertical: "top",
          marginBottom: 14,
        },
        saveButton: {
          backgroundColor: colors.primary,
          borderRadius: 12,
          paddingVertical: 13,
          alignItems: "center",
          justifyContent: "center",
        },
        saveButtonDisabled: {
          opacity: 0.6,
        },
        saveButtonText: {
          color: colors.primaryForeground,
          fontSize: 15,
          fontWeight: "600",
        },
        skipButton: {
          paddingVertical: 12,
          alignItems: "center",
          justifyContent: "center",
        },
        skipButtonText: {
          color: colors.inkMuted,
          fontSize: 14,
          fontWeight: "500",
        },
      }),
    [colors],
  );

  return (
    <SlideUpModal
      visible={message !== null}
      onBackdropPress={onClose}
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        testID="feedback-viewport"
        behavior="padding"
        pointerEvents="box-none"
        style={s.viewport}
      >
        <ScrollView
          ref={scrollRef}
          style={s.sheet}
          contentContainerStyle={s.content}
          keyboardShouldPersistTaps="handled"
          onLayout={revealNote}
          onContentSizeChange={revealNote}
        >
          <View style={s.handle} />
          <Text style={s.title}>{t("feedback.sheetTitle")}</Text>
          <View style={s.badge}>
            <Text style={s.badgeText}>{t("feedback.optionalBadge")}</Text>
          </View>

          {quickTags.length > 0 && (
            <View style={s.chipsRow}>
              {quickTags.map((tag) => {
                const active = selectedTags.includes(tag);
                return (
                  <Pressable
                    key={tag}
                    onPress={() => toggleTag(tag)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[s.chip, active && s.chipSelected]}
                  >
                    <Text style={[s.chipText, active && s.chipTextSelected]}>
                      {tag}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          <TextInput
            ref={inputRef}
            value={note}
            onChangeText={setNote}
            placeholder={t("feedback.placeholder")}
            placeholderTextColor={colors.inkMuted}
            multiline
            maxLength={2000}
            style={s.input}
          />

          <Pressable
            onPress={() => {
              void handleSave();
            }}
            disabled={isSaving}
            accessibilityRole="button"
            style={[s.saveButton, isSaving && s.saveButtonDisabled]}
          >
            <Text style={s.saveButtonText}>
              {isSaving ? t("feedback.saving") : t("feedback.save")}
            </Text>
          </Pressable>

          <Pressable
            onPress={onClose}
            disabled={isSaving}
            accessibilityRole="button"
            style={s.skipButton}
          >
            <Text style={s.skipButtonText}>{t("feedback.keepDownOnly")}</Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SlideUpModal>
  );
}
