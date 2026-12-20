"use client";

import { LOCAL_USER_EMAIL, LOCAL_USER_ID, LOCAL_USER_NAME } from "@zora/shared";
import type { ReactNode } from "react";

const user = {
  id: LOCAL_USER_ID,
  email: LOCAL_USER_EMAIL,
  user_metadata: { display_name: LOCAL_USER_NAME, avatar_url: null },
};
const localViewer = {
  user,
  session: { access_token: "local", user },
  loading: false,
};

// Keep the existing consumer API while all requests use the same local viewer.
export function AuthProvider({ children }: { children: ReactNode }) {
  return children;
}

export function useAuth() {
  return localViewer;
}
