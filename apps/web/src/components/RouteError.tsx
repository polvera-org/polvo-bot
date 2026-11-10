import { Banner, Button } from "@polvo/ui";
import { isRouteErrorResponse, useNavigate, useRouteError } from "react-router";

/** Route-level error element: one broken view keeps the frame (sidebar, tab bar) usable. */
export function RouteError() {
  const error = useRouteError();
  const navigate = useNavigate();
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : "Unknown error";
  return (
    <div className="page-center">
      <Banner
        tone="danger"
        title="This view couldn't load."
        action={
          <Button size="sm" onClick={() => void navigate(0)}>
            Try again
          </Button>
        }
      >
        {message}
      </Banner>
    </div>
  );
}
