import { stopBackground } from "./vehicleBackground";
import { Platform } from "react-native";
import * as SecureStore from "expo-secure-store";

const TOKEN_STORAGE_KEY = "hdriven_mobile_token";
const USER_STORAGE_KEY = "hdriven_mobile_user";

export type MobileUser = {
  id: string;
  email: string;
  role: "RIDER" | "DRIVER" | "ADMIN" | string;
  name: string | null;
};

export type LoginResult = {
  token: string;
  user: MobileUser;
};

async function setItem(key: string, value: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof localStorage === "undefined") {
      throw new Error("Browser storage is unavailable.");
    }

    localStorage.setItem(key, value);
    return;
  }

  await SecureStore.setItemAsync(key, value);
}

async function getItem(key: string): Promise<string | null> {
  if (Platform.OS === "web") {
    return typeof localStorage === "undefined"
      ? null
      : localStorage.getItem(key);
  }

  return SecureStore.getItemAsync(key);
}

async function removeItem(key: string): Promise<void> {
  if (Platform.OS === "web") {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(key);
    }
    return;
  }

  await SecureStore.deleteItemAsync(key);
}

export async function saveAuth(result: LoginResult): Promise<void> {
  await setItem(USER_STORAGE_KEY, JSON.stringify(result.user));
  await setItem(TOKEN_STORAGE_KEY, result.token);
}

export async function getAuthToken(): Promise<string | null> {
  return getItem(TOKEN_STORAGE_KEY);
}

// Display only. The API authorizes requests with the session token.
export async function readMenuUser(): Promise<MobileUser | null> {
  if (!await getAuthToken()) return null;
  const value = await getItem(USER_STORAGE_KEY);
  if (!value) return null;
  const user = JSON.parse(value) as MobileUser;
  if (typeof user?.email !== "string" || typeof user.role !== "string") return null;
  return { ...user, name: typeof user.name === "string" ? user.name.trim() : null };
}

export async function clearAuth(): Promise<void> {
  stopBackground();
  await Promise.all([
    removeItem(TOKEN_STORAGE_KEY),
    removeItem(USER_STORAGE_KEY),
  ]);
}