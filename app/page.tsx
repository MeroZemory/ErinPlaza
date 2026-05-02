import { getCurrentAuthState } from "../lib/auth-store";
import { loadCommunityData } from "../lib/community-data";
import ErinPlazaClient from "./erin-plaza-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [data, authState] = await Promise.all([loadCommunityData(), getCurrentAuthState()]);
  return (
    <ErinPlazaClient
      data={data}
      initialProfile={authState.profile}
      needsProfile={authState.needsProfile}
      accountLabel={authState.accountLabel}
    />
  );
}
