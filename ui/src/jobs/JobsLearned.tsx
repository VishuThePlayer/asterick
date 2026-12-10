import { Sparkles } from "lucide-react";

import { ScrollPage } from "../components/ScrollPage";
import { EmptyState } from "../ui/EmptyState";

/** The Job Manager's preferences and lessons. They depend on job learning, which is not built yet. */
export function JobsLearned() {
  return (
    <ScrollPage>
      <EmptyState icon={Sparkles} title="Learned preferences will arrive with job learning.">
        Once the Job Manager learns from the jobs you skip and the applications you send, what it noticed will be listed here.
      </EmptyState>
    </ScrollPage>
  );
}
