import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { jobsApi, type LlmStatus, type LocalPreset } from "../jobs/api";
import { ActionButton } from "../kit/arc/ActionButton";
import { Alert } from "../kit/arc/Alert";
import { Skeleton } from "../ui/Skeleton";
import { StatusChip } from "../ui/Status";
import { useToast } from "../ui/Toast";

const POLL_MS = 5_000;

/** The preset that is loaded, by the model name the server reports. */
function isLoaded(preset: LocalPreset, status: LlmStatus | undefined): boolean {
  const model = status?.localInfo;
  if (!model?.ok) return false;
  return model.model.toLowerCase().includes(preset.id.startsWith("glm") ? "glm" : "gemma");
}

/** Starts and stops the local models the job engine can launch, and says what is loaded and whether memory allows more. */
export function ModelControls() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const presets = useQuery({ queryKey: ["job-engine", "presets"], queryFn: jobsApi.localPresets, retry: false });
  const status = useQuery({ queryKey: ["job-engine", "llm"], queryFn: jobsApi.llmStatus, refetchInterval: POLL_MS, retry: false });
  const watchdog = useQuery({ queryKey: ["job-engine", "watchdog"], queryFn: jobsApi.watchdog, refetchInterval: POLL_MS, retry: false });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["job-engine", "llm"] });

  const start = useMutation({
    mutationFn: (preset: LocalPreset) => jobsApi.startLocal(preset.id),
    onSuccess: (_, preset) => toast.show({ message: `Loading ${preset.label}. It takes 2 to 3 minutes.` }),
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
    onSettled: refresh,
  });
  const stop = useMutation({
    mutationFn: jobsApi.stopLocal,
    onSuccess: () => toast.show({ message: "The local model is stopped and its memory is free." }),
    onError: (error) => toast.show({ message: error.message, tone: "error" }),
    onSettled: refresh,
  });

  const loaded = status.data?.localInfo?.ok ? status.data.localInfo : undefined;
  const pressure = watchdog.data?.now;
  const busy = start.isPending || stop.isPending;

  if (presets.error) return <Alert tone="danger" title={`The job engine did not answer: ${presets.error.message}`} />;

  return (
    <div className="model-controls">
      <p className="model-line">
        <StatusChip
          status={loaded ? "running" : "stopped"}
          label={loaded ? `${loaded.model}, ${Math.round(loaded.nCtx / 1024)}K context, ${loaded.vision ? "sees images" : "text only"}` : "No local model is running"}
        />
      </p>
      <Alert tone="warning" open={Boolean(pressure && pressure.pressure !== "ok")} title={`Memory is tight: ${pressure?.reason ?? ""}. Heavy work waits.`} />
      <p className="quiet">
        {presets.data?.available === false
          ? "The folder with llama.cpp was not found. Plug in the drive, or set LOCAL_AI_DIR, to start local models."
          : "One model runs at a time because they share the GPU. Starting one stops the other."}
      </p>
      <ul className="preset-list">
        {presets.isLoading &&
          [0, 1, 2].map((row) => (
            <li key={row} className="preset" aria-hidden="true">
              <Skeleton width="60%" height={14} />
            </li>
          ))}
        {(presets.data?.presets ?? []).map((preset) => {
          const active = isLoaded(preset, status.data);
          return (
            <li key={preset.id} className="preset" data-active={active || undefined}>
              <p className="preset-name">
                {preset.label}
                {active && <span className="preset-on">in use</span>}
              </p>
              <p className="preset-need" title="Free RAM it needs to start">
                {preset.needGb} GB
              </p>
              {/* No button here is the page's main one: starting a model is a choice among equals. */}
              <ActionButton
                size="sm"
                label={active ? "Stop" : "Start"}
                pendingLabel={active ? "Stopping" : "Starting"}
                successLabel={active ? "Stopped" : "Loading"}
                disabled={!presets.data?.available || (busy && start.variables?.id !== preset.id)}
                onAction={() => (active ? stop.mutateAsync() : start.mutateAsync(preset))}
                onActionError={() => undefined}
                aria-label={`${active ? "Stop" : "Start"} ${preset.label}`}
              />
              <p className="preset-detail">{preset.detail}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
