import { Link } from "react-router";

import { useModelDown } from "./useModelDown";

/** One amber line, with the diamond of "rests", where he would ask the model for something while it is down. */
export function ModelDownNotice({ children, link = true, down }: { children: string; link?: boolean; down?: boolean }) {
  const modelDown = useModelDown();
  if (!(down ?? modelDown)) return null;
  return (
    <p className="model-down" role="status">
      <i className="model-down-mark" aria-hidden="true" />
      <span>
        {children}
        {link && (
          <>
            {" "}
            <Link className="link" to="/settings#system">
              See System
            </Link>
          </>
        )}
      </span>
    </p>
  );
}
