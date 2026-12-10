import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useToast } from "../ui/Toast";
import { jobsApi, type JobStatus } from "./api";
import { JOB_QUERY_KEYS } from "./hooks";

/** The changes a job can go through, each refreshing the lists afterwards and reporting a failure as a toast. */
export function useJobActions() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const refresh = () => Promise.all(JOB_QUERY_KEYS.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const failed = (error: Error) => toast.show({ message: error.message, tone: "error" });

  const setStatus = useMutation({
    mutationFn: ({ ids, status }: { ids: string[]; status: JobStatus }) => Promise.all(ids.map((id) => jobsApi.updateJob(id, { status }))),
    onError: failed,
    onSettled: refresh,
  });

  const apply = useMutation({
    mutationFn: (ids: string[]) => jobsApi.queueApplications(ids),
    onSuccess: (_, ids) => toast.show({ message: ids.length === 1 ? "Application queued. It will ask before submitting." : `${ids.length} applications queued. Each will ask before submitting.` }),
    onError: failed,
    onSettled: refresh,
  });

  const remove = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => jobsApi.deleteJob(id))),
    onError: failed,
    onSettled: refresh,
  });

  return { setStatus, apply, remove };
}
