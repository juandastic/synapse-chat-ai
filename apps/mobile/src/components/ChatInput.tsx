import { useState, useCallback, useEffect, useRef, useMemo } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  Pressable,
  ScrollView,
  Image,
  ActivityIndicator,
} from "react-native";
import { useMutation, useQuery } from "convex/react";
import { usePostHog } from "posthog-react-native";
import { useTranslation } from "react-i18next";
import { api } from "@synapse/backend/api";
import {
  CHAT_MODELS,
  MAX_MESSAGE_LENGTH,
  MAX_PDF_BYTES,
  DEFAULT_CHAT_MODEL,
  type ChatModelOption,
} from "@synapse/backend/chatModels";
import { Id } from "@synapse/backend/dataModel";
import { File } from "expo-file-system";
import { fetch as expoFetch } from "expo/fetch";
import { Send, ImagePlus, FileText, Pencil, X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { impactFeedback } from "../lib/haptics";
import { captureError } from "../lib/analytics";

import { useTheme } from "../contexts/ThemeContext";
import { useChatContext } from "../contexts/useChatContext";
import { useStreamResponse } from "../hooks/useStreamResponse";
import { useImagePicker, PickedImage } from "../hooks/useImagePicker";
import { ChatModelSelector } from "./ChatModelSelector";
import { VoiceDictation } from "./VoiceDictation";
import { appendTranscript } from "@synapse/backend/audio";
import {
  getImageUploadErrorTelemetry,
  ImageUploadError,
  useImageUpload,
} from "../hooks/useImageUpload";

interface ChatInputProps {
  threadId: Id<"threads">;
}

export function ChatInput({ threadId }: ChatInputProps) {
  const [pdf, setPdf] = useState<File | null>(null);
  const generatePdfUpload = useMutation(api.r2.generatePdfUploadUrl);
  const [content, setContent] = useState("");
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSavingModel, setIsSavingModel] = useState(false);
  const textInputRef = useRef<TextInput>(null);
  const { colors } = useTheme();

  const { isGenerating, startStreaming, editingMessage, cancelEditing } =
    useChatContext();
  const sendMessage = useMutation(api.messages.send);
  const saveChatModel = useMutation(api.users.setChatModel);
  const chatSettings = useQuery(api.users.getChatSettings);
  const selectedModelId = chatSettings?.model ?? DEFAULT_CHAT_MODEL.id;
  const editLastMessageAndResend = useMutation(
    api.messages.editLastMessageAndResend,
  );
  const uploadImage = useImageUpload();
  const streamResponse = useStreamResponse();
  const usageStatus = useQuery(api.usageLimits.getUsageStatus);
  const modelCapabilities = useQuery(api.messages.getModelCapabilities, {
    threadId,
  });
  const posthog = usePostHog();
  const { t, i18n } = useTranslation("chat");
  const insets = useSafeAreaInsets();

  const {
    images,
    pickImages,
    removeImage,
    clearImages,
    restoreImages,
    maxImages,
  } = useImagePicker();

  const availableModels: readonly ChatModelOption[] = chatSettings?.models
    ?.length
    ? chatSettings.models
    : CHAT_MODELS;
  const activeModel =
    chatSettings?.selectedModel ??
    availableModels.find((model) => model.id === selectedModelId) ??
    availableModels[0] ??
    DEFAULT_CHAT_MODEL;
  const contextHasImages =
    modelCapabilities?.hasImages === true || images.length > 0;
  const pdfMismatch = !!pdf && modelCapabilities?.acceptsPdf === false;
  const modelUnavailable =
    !editingMessage &&
    (pdfMismatch ||
      (!activeModel.images &&
        (contextHasImages || modelCapabilities === undefined)));

  async function pickPdf() {
    setError(null);
    try {
      const picked = await File.pickFileAsync({
        mimeTypes: ["application/pdf"],
      });
      if (picked.canceled) return;
      const file = picked.result;
      if (file.size > MAX_PDF_BYTES || !file.size) {
        setError(t("chatInput.pdfInvalid"));
        return;
      }
      setPdf(file);
    } catch {
      setError(t("chatInput.pdfInvalid"));
    }
  }

  const handleSelectModel = async (model: string) => {
    setIsSavingModel(true);
    setError(null);
    try {
      await saveChatModel({ model });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : t("chatInput.modelSaveFailed"),
      );
    } finally {
      setIsSavingModel(false);
    }
  };

  useEffect(() => {
    if (!editingMessage) return;

    setContent(editingMessage.content);
    setPdf(null);
    clearImages();
    setError(null);

    const focusTimer = setTimeout(() => textInputRef.current?.focus(), 100);
    return () => clearTimeout(focusTimer);
  }, [editingMessage, clearImages]);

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
      modelUnavailable ||
      voiceBusy
    )
      return;

    setIsSubmitting(true);
    setError(null);
    impactFeedback("light");

    const savedContent = content;
    setPdf(null);
    const savedImages = [...images];

    // Optimistic clear
    setContent("");
    clearImages();

    try {
      let attachment;
      if (pdf) {
        setIsUploading(true);
        const { key, url } = await generatePdfUpload({});
        const response = await expoFetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          // expo/fetch overrides the MIME header for File bodies.
          body: await pdf.bytes(),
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
        const uploadPromises = savedImages.map(
          async (img: PickedImage, index) => {
            const operationId = `${Date.now()}-${index}-${Math.random()
              .toString(36)
              .slice(2, 8)}`;
            const startedAt = Date.now();

            posthog?.capture("image_upload_started_mobile", {
              operation_id: operationId,
              thread_id: threadId,
              image_index: index,
              image_count: savedImages.length,
              mime_type: img.mimeType,
              ...(img.fileSize === undefined
                ? {}
                : { file_size_bytes: img.fileSize }),
              uri_scheme: img.uri.split(":", 1)[0] || "unknown",
            });

            try {
              const result = await uploadImage(img);
              posthog?.capture("image_upload_succeeded_mobile", {
                operation_id: operationId,
                thread_id: threadId,
                image_index: index,
                image_count: savedImages.length,
                ...result.telemetry,
              });
              return result.key;
            } catch (uploadError) {
              const telemetry = getImageUploadErrorTelemetry(uploadError);
              const failureContext = {
                operation_id: operationId,
                thread_id: threadId,
                image_index: index,
                image_count: savedImages.length,
                duration_ms: Date.now() - startedAt,
                ...(telemetry ?? {}),
              };
              posthog?.capture("image_upload_failed_mobile", failureContext);
              captureError(uploadError, {
                source: "chat_input",
                action: "upload_image",
                ...failureContext,
              });
              throw uploadError;
            }
          },
        );
        imageKeys = await Promise.all(uploadPromises);
        setIsUploading(false);
      }

      const result = editingMessage
        ? await editLastMessageAndResend({
            messageId: editingMessage._id,
            content: trimmedContent,
          })
        : await sendMessage({
            threadId,
            content: trimmedContent,
            ...(attachment && { pdf: attachment }),
            ...(imageKeys && imageKeys.length > 0 ? { imageKeys } : {}),
          });

      posthog?.capture(
        editingMessage ? "message_edited_mobile" : "message_sent_mobile",
        {
          thread_id: threadId,
          has_images: hasImages,
          image_count: savedImages.length,
        },
      );

      if (editingMessage) cancelEditing();

      startStreaming(result.assistantMessageId);
      void streamResponse(result.assistantMessageId, result.sessionId);
    } catch (err) {
      setPdf(pdf);
      setContent(savedContent);
      restoreImages(savedImages);
      setIsUploading(false);
      const uploadTelemetry = getImageUploadErrorTelemetry(err);
      const message =
        err instanceof ImageUploadError
          ? err.telemetry.upload_stage === "prepare_file"
            ? t("chatInput.imageReadFailed")
            : t("chatInput.imageUploadFailed")
          : err instanceof Error
            ? err.message
            : t("chatInput.sendFailed");
      setError(message);
      console.error("[ChatInput] Failed to send message:", err);
      // Upload failures are captured at the per-image boundary above so the
      // exception shares an operation_id with its started/failed events.
      if (!uploadTelemetry) {
        captureError(err, {
          source: "chat_input",
          action: "send_message",
          thread_id: threadId,
          has_images: hasImages,
          image_count: savedImages.length,
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [
    content,
    trimmedContent,
    tooLong,
    pdf,
    generatePdfUpload,
    images,
    isSubmitting,
    voiceBusy,
    isSavingModel,
    isGenerating,
    modelUnavailable,
    editingMessage,
    sendMessage,
    editLastMessageAndResend,
    uploadImage,
    threadId,
    startStreaming,
    streamResponse,
    clearImages,
    restoreImages,
    cancelEditing,
    posthog,
    t,
  ]);

  const handleCancelEditing = useCallback(() => {
    setContent("");
    clearImages();
    setError(null);
    cancelEditing();
  }, [cancelEditing, clearImages]);

  // Usage limits
  const msgLimit = usageStatus?.dailyMessages;
  const isUnlimited = msgLimit?.limit === -1;
  const isAtLimit =
    !isUnlimited && msgLimit != null && msgLimit.used >= msgLimit.limit;
  const usagePercent =
    !isUnlimited && msgLimit ? msgLimit.used / msgLimit.limit : 0;

  const baseDisabled =
    isSubmitting || isSavingModel || isGenerating || isAtLimit;
  const isDisabled = baseDisabled || voiceBusy;
  const canSubmit =
    !tooLong &&
    (trimmedContent.length > 0 || images.length > 0 || !!pdf) &&
    !isDisabled &&
    !modelUnavailable;
  const canAttach = !editingMessage && images.length < maxImages && !isDisabled;

  const s = useMemo(
    () =>
      StyleSheet.create({
        wrapper: {
          paddingHorizontal: 12,
          paddingTop: 6,
          backgroundColor: colors.paper,
        },
        container: {
          borderRadius: 20,
          borderWidth: 1,
          borderColor: colors.rule,
          backgroundColor: colors.card,
          overflow: "hidden",
        },
        imageStrip: {
          maxHeight: 72,
        },
        editingBar: {
          minHeight: 40,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingLeft: 12,
          paddingRight: 6,
          borderBottomWidth: 1,
          borderBottomColor: colors.rule,
          backgroundColor: colors.accentLight,
        },
        editingLabel: {
          flex: 1,
          fontSize: 12,
          fontWeight: "600",
          color: colors.ink,
        },
        cancelEditingButton: {
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
        },
        imageStripContent: {
          gap: 8,
          paddingHorizontal: 12,
          paddingTop: 10,
        },
        imagePreview: {
          width: 56,
          height: 56,
          borderRadius: 8,
          overflow: "hidden",
        },
        previewImage: {
          width: 56,
          height: 56,
        },
        removeImageButton: {
          position: "absolute",
          top: -2,
          right: -2,
          width: 20,
          height: 20,
          borderRadius: 10,
          backgroundColor: colors.error,
          alignItems: "center",
          justifyContent: "center",
        },
        inputRow: {
          flexDirection: "row",
          alignItems: "flex-end",
          paddingHorizontal: 4,
          paddingVertical: 4,
        },
        modelRow: {
          flexDirection: "row",
          alignItems: "center",
          paddingRight: 12,
          borderTopWidth: StyleSheet.hairlineWidth,
          borderTopColor: colors.rule,
        },
        modelHint: {
          flex: 1,
          fontSize: 11,
          lineHeight: 15,
          color: colors.inkMuted,
        },
        attachButton: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: "center",
          justifyContent: "center",
        },
        attachButtonDisabled: {
          opacity: 0.4,
        },
        textInput: {
          flex: 1,
          fontSize: 15,
          lineHeight: 20,
          color: colors.ink,
          maxHeight: 120,
          paddingVertical: 8,
          paddingHorizontal: 4,
        },
        sendButton: {
          width: 36,
          height: 36,
          borderRadius: 18,
          alignItems: "center",
          justifyContent: "center",
        },
        sendButtonActive: {
          backgroundColor: colors.primary,
        },
        sendButtonDisabled: {
          backgroundColor: colors.accentLight,
        },
        errorText: {
          fontSize: 12,
          color: colors.error,
          textAlign: "center",
          marginTop: 6,
        },
        usage: {
          fontSize: 11,
          color: colors.inkMuted,
          textAlign: "center",
          marginTop: 6,
        },
        usageWarning: {
          color: colors.amber,
        },
        limitReached: {
          fontSize: 12,
          color: colors.error,
          textAlign: "center",
          marginTop: 6,
          fontWeight: "500",
        },
        aiDisclaimer: {
          fontSize: 10,
          color: colors.inkMuted,
          textAlign: "center",
          marginTop: 0,
          opacity: 0.7,
        },
      }),
    [colors],
  );

  return (
    <View
      style={[
        s.wrapper,
        {
          paddingBottom: Math.max(4, insets.bottom),
        },
      ]}
    >
      <View style={s.container}>
        {editingMessage && (
          <View style={s.editingBar}>
            <Pencil size={14} color={colors.accent} />
            <Text style={s.editingLabel}>{t("chatInput.editingMessage")}</Text>
            <Pressable
              style={s.cancelEditingButton}
              onPress={handleCancelEditing}
              accessibilityLabel={t("chatInput.cancelEditing")}
            >
              <X size={17} color={colors.inkMuted} />
            </Pressable>
          </View>
        )}

        {pdf && (
          <View style={s.editingBar}>
            <FileText size={18} color={colors.accent} />
            <View style={{ flex: 1 }}>
              <Text numberOfLines={1} style={{ color: colors.ink }}>
                {pdf.name || "document.pdf"}
              </Text>
              <Text
                style={{
                  fontSize: 12,
                  color: pdfMismatch ? colors.error : colors.inkMuted,
                }}
              >
                {t(pdfMismatch ? "chatInput.pdfMismatch" : "chatInput.pdfTurn")}
              </Text>
            </View>
            <Pressable
              style={s.cancelEditingButton}
              onPress={() => setPdf(null)}
              accessibilityLabel={t("chatInput.removePdf")}
            >
              <X size={18} color={colors.inkMuted} />
            </Pressable>
          </View>
        )}

        {/* Image previews */}
        {images.length > 0 && (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={s.imageStrip}
            contentContainerStyle={s.imageStripContent}
          >
            {images.map((img) => (
              <View key={img.id} style={s.imagePreview}>
                <Image source={{ uri: img.uri }} style={s.previewImage} />
                <Pressable
                  style={s.removeImageButton}
                  onPress={() => removeImage(img.id)}
                  accessibilityLabel={t("chatInput.removeImage")}
                >
                  <X size={12} color={colors.white} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        )}

        <VoiceDictation
          key={`${threadId}:${editingMessage?._id ?? "new"}`}
          disabled={baseDisabled}
          onTranscript={(text) =>
            setContent((draft) => appendTranscript(draft, text))
          }
          onBusyChange={setVoiceBusy}
        />

        {/* Input row */}
        <View style={s.inputRow}>
          <Pressable
            style={[s.attachButton, !canAttach && s.attachButtonDisabled]}
            onPress={pickImages}
            disabled={!canAttach}
            accessibilityLabel={t("chatInput.attachImages")}
          >
            <ImagePlus
              size={20}
              color={canAttach ? colors.inkMuted : colors.rule}
            />
          </Pressable>

          {!editingMessage && !pdf && (
            <Pressable
              style={s.attachButton}
              onPress={pickPdf}
              disabled={isDisabled}
              accessibilityLabel={t("chatInput.attachPdf")}
            >
              <FileText
                size={20}
                color={isDisabled ? colors.rule : colors.inkMuted}
              />
            </Pressable>
          )}
          <TextInput
            ref={textInputRef}
            style={s.textInput}
            value={content}
            onChangeText={(text) => {
              setContent(text);
              if (error) setError(null);
            }}
            placeholder={
              isGenerating
                ? t("chatInput.waitingForResponse")
                : editingMessage
                  ? t("chatInput.editPlaceholder")
                  : t("chatInput.placeholder")
            }
            placeholderTextColor={colors.inkMuted}
            multiline
            // @ts-expect-error -- bounces is not in RN types but passed through to UIScrollView on iOS
            bounces={false}
            editable={!isDisabled}
            returnKeyType="default"
          />

          <Pressable
            style={[
              s.sendButton,
              canSubmit ? s.sendButtonActive : s.sendButtonDisabled,
            ]}
            onPress={handleSubmit}
            disabled={!canSubmit}
            accessibilityLabel={t("chatInput.sendMessage")}
          >
            {isUploading || isSubmitting || isGenerating ? (
              <ActivityIndicator
                size="small"
                color={canSubmit ? colors.primaryForeground : colors.inkMuted}
              />
            ) : (
              <Send
                size={18}
                color={canSubmit ? colors.primaryForeground : colors.inkMuted}
              />
            )}
          </Pressable>
        </View>
        {chatSettings?.modelSelectorEnabled && (
          <View style={s.modelRow}>
            {!editingMessage && (
              <ChatModelSelector
                key={threadId}
                modelId={selectedModelId}
                models={availableModels}
                selectedModel={activeModel}
                onSelect={(model) => void handleSelectModel(model)}
                hasImages={contextHasImages}
                capabilitiesLoading={modelCapabilities === undefined}
                disabled={isDisabled}
              />
            )}
            {(editingMessage || (modelUnavailable && !pdfMismatch)) && (
              <Text style={s.modelHint}>
                {t(
                  editingMessage
                    ? "chatInput.modelEditingHint"
                    : contextHasImages
                      ? "chatInput.modelImageMismatch"
                      : "chatInput.modelCheckingImages",
                )}
              </Text>
            )}
          </View>
        )}
      </View>

      {characterCount && (
        <Text
          style={tooLong ? s.errorText : s.usage}
          accessibilityLiveRegion={tooLong ? "polite" : "none"}
        >
          {characterCount}
        </Text>
      )}

      {/* Error */}
      {error && <Text style={s.errorText}>{error}</Text>}

      {/* Usage indicator */}
      {!isUnlimited &&
        msgLimit != null &&
        (isAtLimit ? (
          <Text style={s.limitReached}>
            {t("chatInput.dailyLimitReached", { limit: msgLimit.limit })}
          </Text>
        ) : (
          <Text style={[s.usage, usagePercent >= 0.8 && s.usageWarning]}>
            {t("chatInput.messagesUsage", {
              used: msgLimit.used,
              limit: msgLimit.limit,
            })}
          </Text>
        ))}

      {/* AI disclaimer (EU AI Act / Apple 5.1.2(i) disclosure) */}
      <Text style={s.aiDisclaimer}>
        {i18n.language === "es"
          ? "Synapse es IA. Puede equivocarse."
          : "Synapse is AI. It may be inaccurate."}
      </Text>
    </View>
  );
}
