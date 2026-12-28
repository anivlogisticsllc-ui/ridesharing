//mobile/components/DriverBookingChatModal.tsx

import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import { Text, TextInput } from "./DisplaySize";
import { apiRequest } from "../services/api";
import { getAuthToken } from "../services/auth";
import DriverActionButton from "./DriverActionButton";

type ChatMessage = {
  id: string; body: string; createdAt: string;
  sender: { id: string; name: string | null; publicId: string | null };
};
type ChatResponse =
  | { ok: true; messages: ChatMessage[]; readOnly: boolean }
  | { ok: false; error: string };
type SendResponse = { ok: true; message: ChatMessage } | { ok: false; error: string };
type Props = {
  visible: boolean;
  conversationId: string | null;
  prefill: string;
  onClose: () => void;
};

export default function DriverBookingChatModal({ visible, conversationId, prefill, onClose }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const lifecycleRef = useRef(0);
  const sendingRef = useRef(false);
  const activeRef = useRef(false);
  const refreshRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    if (!visible || !conversationId) return;
    lifecycleRef.current += 1;
    sendingRef.current = false;
    setSending(false);
    setSendError(null);
    let disposed = false;
    let pending = false;
    let firstLoad = true;
    activeRef.current = true;
    setMessages([]);
    setInput(prefill);
    setLoading(true);
    setReadOnly(false);
    setError(null);
    async function load() {
      if (disposed || pending) return;
      pending = true;
      try {
        const token = await getAuthToken();
        if (!token) throw new Error("Please sign in to use chat.");
        const result = await apiRequest<ChatResponse>(
          `/api/mobile/driver/chat/${encodeURIComponent(conversationId!)}`, { token }
        );
        if (disposed) return;
        if (!result.ok) throw new Error(result.error);
        setMessages(result.messages);
        setReadOnly(result.readOnly);
        if (firstLoad) {
          // Existing conversations open without replacing a message with a new greeting.
          setInput(result.messages.length === 0 && !result.readOnly ? prefill : "");
          firstLoad = false;
        }
        if (!sendingRef.current) setError(null);
      } catch (error) {
        if (!disposed) setError(error instanceof Error ? error.message : "Unable to load chat.");
      } finally {
        pending = false;
        if (!disposed) setLoading(false);
      }
    }
    refreshRef.current = load;
    void load();
    const timer = setInterval(() => { void load(); }, 5000);
    return () => {
      disposed = true;
      lifecycleRef.current += 1;
      activeRef.current = false;
      refreshRef.current = null;
      clearInterval(timer);
    };
  }, [visible, conversationId, prefill]);

  async function send() {
    const text = input.trim();
    if (!conversationId || !text || readOnly || loading || sendingRef.current) return;
    const lifecycle = lifecycleRef.current;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    try {
      const token = await getAuthToken();
      if (!token) throw new Error("Please sign in to send a message.");
      const result = await apiRequest<SendResponse>(
        `/api/mobile/driver/chat/${encodeURIComponent(conversationId)}`,
        { token, method: "POST", body: { body: text } }
      );
      if (!result.ok) throw new Error(result.error);
      if (activeRef.current && lifecycle === lifecycleRef.current) {
        setInput("");
        onClose();
      }
    } catch (error) {
      if (activeRef.current && lifecycle === lifecycleRef.current) setSendError(error instanceof Error ? error.message : "Unable to send message. Your draft is still here.");
    } finally {
      if (lifecycle === lifecycleRef.current) {
        sendingRef.current = false;
        if (activeRef.current) setSending(false);
      }
    }
  }
  function close() {
    if (!sendingRef.current) onClose();
  }

  return (
    <Modal visible={visible && Boolean(conversationId)} transparent animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1, justifyContent: "center", padding: 20, backgroundColor: "rgba(15,23,42,0.5)" }}>
        <View accessibilityViewIsModal style={{ width: "100%", maxWidth: 560, maxHeight: "90%", alignSelf: "center", borderRadius: 22, backgroundColor: "#ffffff", padding: 22 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
            <Text style={{ fontSize: 22, fontWeight: "700", color: "#0f172a" }}>Chat with rider</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close chat" disabled={sending} onPress={close}
              style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ fontSize: 24, color: "#64748b" }}>×</Text>
            </Pressable>
          </View>
          <Text style={{ color: "#64748b", fontSize: 13, marginBottom: 18 }}>Review your message before sending.</Text>
          <ScrollView style={{ maxHeight: 220 }} keyboardShouldPersistTaps="handled">
            {loading ? <ActivityIndicator style={{ marginVertical: 16 }} /> : messages.length === 0 ? <Text style={{ color: "#64748b", marginBottom: 16 }}>No messages yet.</Text> : messages.map((message) => (
              <View key={message.id} style={{ backgroundColor: "#f1f5f9", padding: 12, borderRadius: 12, marginBottom: 10 }}>
                <Text style={{ fontSize: 12, color: "#64748b", marginBottom: 5 }}>{message.sender.publicId || message.sender.name || "User"} · {new Date(message.createdAt).toLocaleTimeString()}</Text>
                <Text style={{ fontSize: 15, color: "#0f172a" }}>{message.body}</Text>
              </View>
            ))}
          </ScrollView>
          {error || sendError ? <View style={{ marginBottom: 12 }}>
            <Text accessibilityRole="alert" style={{ color: "#b91c1c", fontSize: 13 }}>{sendError ?? error}</Text>
            <Pressable accessibilityRole="button" onPress={() => { void refreshRef.current?.(); }} style={{ paddingVertical: 10 }}><Text style={{ color: "#4f46e5", fontWeight: "600" }}>Refresh chat</Text></Pressable>
          </View> : null}
          {readOnly ? <Text style={{ color: "#64748b", paddingVertical: 12 }}>This chat is read-only while the meter runs and after the ride ends.</Text> : <>
            <TextInput accessibilityLabel="Message to rider" value={input} onChangeText={setInput} multiline maxLength={2000}
              editable={!loading && !sending} placeholder="Type a message..."
              style={{ minHeight: 96, maxHeight: 160, borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 14, padding: 14, fontSize: 15, color: "#0f172a", textAlignVertical: "top", marginBottom: 16 }} />
            <DriverActionButton title={sending ? "Sending..." : "Send"} loading={sending} disabled={loading || !input.trim()} onPress={() => { void send(); }} />
          </>}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
