import {
  OPEN_PENCIL_EDITOR_VERSION,
  type OpenPencilStatusResponse,
} from "@zora/shared";

export function supportsOpenPencilDocuments(status: OpenPencilStatusResponse) {
  return (
    status.available &&
    status.version === OPEN_PENCIL_EDITOR_VERSION &&
    status.upstreamCommit === "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294"
  );
}
