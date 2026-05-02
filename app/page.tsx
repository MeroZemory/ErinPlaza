import { getCurrentProfile } from "../lib/auth-store";
import { loadCommunityData } from "../lib/community-data";
import ErinPlazaClient from "./erin-plaza-client";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [data, profile] = await Promise.all([loadCommunityData(), getCurrentProfile()]);
  return <ErinPlazaClient data={data} initialProfile={profile} />;
}
