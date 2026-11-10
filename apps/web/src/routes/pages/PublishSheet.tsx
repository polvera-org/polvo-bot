import { Banner, Button, Sheet, SkeletonList, useToast } from "@polvo/ui";

import { useAnswerPublish, useApproval, type Page } from "../../api";

/** What the owner is about to do, from the server's own words for the action. */
function wording(action: string | undefined, page: Page, version: number) {
  if (action === "Restore page version")
    return { title: `Go back to version ${version}?`, confirm: `Go back to version ${version}` };
  if (action === "Update page")
    return { title: `Publish version ${version}?`, confirm: `Publish version ${version}` };
  return { title: `Publish "${page.title}"?`, confirm: "Publish" };
}

/**
 * Publishing is outward: it changes what other people can open. So the owner's OK is asked for
 * here, on the spot, with exactly what the server says will happen (the page, the address, the
 * version, who can see it). The question already exists as an approval by the time this opens.
 */
export function PublishSheet({
  page,
  version,
  approvalId,
  onClose,
  onPublished,
}: {
  page: Page;
  version: number;
  approvalId: string;
  onClose: () => void;
  onPublished: () => void;
}) {
  const approval = useApproval(approvalId);
  const answer = useAnswerPublish();
  const { toast } = useToast();
  const data = approval.data;
  const words = wording(data?.action, page, version);
  const open = data === undefined || data.status === "pending";

  const publish = () =>
    answer.mutate(
      { name: page.name, approvalId, decision: "approve", version },
      {
        onSuccess: () => {
          onPublished();
          onClose();
        },
        onError: () =>
          toast({
            title: "Couldn't publish. Nothing changed.",
            description: "Try again in a moment.",
            variant: "danger",
          }),
      },
    );

  return (
    <Sheet
      open
      onClose={onClose}
      size="sm"
      title={words.title}
      description="This needs your OK, because it changes what other people can open."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {/* Closing leaves the question waiting. "Not now" is kept for saying no. */}
            {open ? "Decide later" : "Close"}
          </Button>
          {open ? (
            <Button
              variant="primary"
              loading={answer.isPending}
              disabled={data === undefined}
              onClick={publish}
            >
              {words.confirm}
            </Button>
          ) : null}
        </>
      }
    >
      {approval.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load the details."
          action={
            <Button size="sm" onClick={() => void approval.refetch()}>
              Try again
            </Button>
          }
        />
      ) : data === undefined ? (
        <SkeletonList rows={3} label="Loading what will happen" />
      ) : (
        <div className="pg-ask">
          {!open ? (
            <Banner
              tone="info"
              title={
                data.status === "approved"
                  ? "This was already approved."
                  : data.status === "denied"
                    ? "This was declined."
                    : "This ran out of time."
              }
            >
              Nothing more to do here.
            </Banner>
          ) : null}
          <p className="pg-ask__summary">{data.summary}</p>
          <dl className="pg-facts">
            {data.details.map((d) => (
              <div key={d.label}>
                <dt>{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </Sheet>
  );
}
