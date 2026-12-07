import { redirect } from "next/navigation";
import { configured } from "../lib/database";
import { demoActivity, demoJobs, demoProfile } from "../lib/demo";
import { Workspace } from "./workspace/workspace";

export const dynamic = "force-dynamic";

export default function Home() {
  if (configured()) redirect("/workspace");
  // The dynamic server page supplies one clock snapshot for a stable client render.
  // eslint-disable-next-line react-hooks/purity
  const clock = Date.now();
  return <Workspace clock={clock} initialJobs={demoJobs} activity={demoActivity} profile={demoProfile} notices={[
    { id: "n1", job_id: "demo-0", message: "Your Linear resume is ready to review.", read_at: null, created_at: demoJobs[0].discovered_at },
  ]} demo />;
}
