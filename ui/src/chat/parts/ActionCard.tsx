import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";

import { api, type ChatChoice } from "../../api";
import { useNow } from "../../jobs/hooks";
import { modelName } from "../../modelNames";
import { Remaining } from "../ChatWait";
import { actionCard, type TypedFailure } from "./notes";
import { useCaptchaCleared } from "./useCaptchaCleared";
import "./permission.css";
import "./artifact-preview.css";

type Props = { failure: TypedFailure; onRetry?: () => void };

/**
 * A typed failure as a card in the permission card's layout: what happened in one sentence and the buttons that fix it
 * (Open Gemini, Retry, a model to switch to). A failure with no action stays the plain error line, so this draws nothing.
 */
export function ActionCard({ failure, onRetry }: Props) {
  const { id } = useParams();
  const session = id && /^\d+$/.test(id) ? Number(id) : null;
  const queryClient = useQueryClient();
  const [picked, setPicked] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const choice = useQuery({ queryKey: ["chat-choice", session], queryFn: () => api.chatChoice(session as number), enabled: session !== null && picked !== null });
  // The question is sent again once the chat has the new model, so the retry carries it.
  useEffect(() => {
    if (picked !== null && choice.data?.model === picked) {
      setPicked(null);
      onRetry?.();
    }
  }, [picked, choice.data?.model, onRetry]);
  // The card is read once, when the failure came: its countdown runs from there.
  const [card] = useState(() => actionCard(failure));
  const now = useNow();
  const due = card?.countdown ? new Date(card.countdown).getTime() <= now : false;
  // At zero the card asks once by itself; the question is not stored twice (the server answers it where it stands).
  const fired = useRef(false);
  useEffect(() => {
    if (!card?.autoRetry || !due || fired.current || !onRetry) return;
    fired.current = true;
    onRetry();
  }, [card?.autoRetry, due, onRetry]);
  // A CAPTCHA card clears itself once the check is done; only Retry is left.
  const cleared = useCaptchaCleared(failure.action === "captcha");
  if (!card) return null;
  if (cleared)
    return (
      <p className="reply-note action-cleared" role="status">
        The check is done; Gemini is free again.{" "}
        {onRetry && (
          <button type="button" className="choice-hint-switch" onClick={onRetry}>
            Retry
          </button>
        )}
      </p>
    );

  const pickModel = async (model: string) => {
    if (session === null) return;
    setError(null);
    try {
      const saved = await api.setChatChoice(session, { model });
      queryClient.setQueryData<ChatChoice>(["chat-choice", session], saved);
      setPicked(model);
    } catch (failed) {
      setError(failed instanceof Error ? failed.message : String(failed));
    }
  };

  return (
    <section className={card.banner ? "permission-card action-card banner" : "permission-card action-card"} role="alert" aria-label="What to do">
      <div className="permission-head">
        <span>{card.title}</span>
        {card.countdown && !due && (
          <span className="permission-clock action-clock">
            <Remaining until={card.countdown} />
          </span>
        )}
      </div>
      {card.body && <p className="action-body">{card.body}</p>}
      {card.buttons.length > 0 && (
        <div className="permission-actions">
          {card.buttons.map((button, index) =>
            button.kind === "link" ? (
              button.external ? (
                <a key={index} className={index === 0 ? "permission-button primary" : "permission-button"} href={button.href} target="_blank" rel="noreferrer noopener">
                  {button.label}
                </a>
              ) : (
                <Link key={index} className="permission-button" to={button.href}>
                  {button.label}
                </Link>
              )
            ) : button.kind === "retry" ? (
              onRetry && (
                <button key={index} type="button" onClick={onRetry}>
                  {button.label}
                </button>
              )
            ) : (
              <button key={index} type="button" disabled={picked !== null} title={modelName(button.model)} onClick={() => void pickModel(button.model)}>
                {button.label}
              </button>
            ),
          )}
        </div>
      )}
      {error && <p className="permission-error">{error}</p>}
    </section>
  );
}
