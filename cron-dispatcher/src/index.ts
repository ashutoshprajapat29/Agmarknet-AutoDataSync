/**
 * Cloudflare Worker Cron Dispatcher for KhetiQ Mandi Sync.
 * Triggers GitHub Actions workflow_dispatch on exact UTC/IST schedules so runs
 * bypass GitHub's congested `on: schedule` cron queue.
 */
export default {
  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    const scheduledIso = new Date(controller.scheduledTime).toISOString();

    if (!env.GITHUB_DISPATCH_TOKEN) {
      console.error(
        JSON.stringify({
          event: "dispatch_error",
          reason: "missing_github_dispatch_token",
          cron: controller.cron,
          scheduledTime: scheduledIso,
        })
      );
      throw new Error("GITHUB_DISPATCH_TOKEN secret is not configured.");
    }

    const url = `https://api.github.com/repos/${env.GITHUB_OWNER}/${env.GITHUB_REPO}/actions/workflows/${env.GITHUB_WORKFLOW_ID}/dispatches`;

    const response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_DISPATCH_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "khetiq-mandi-cron-dispatcher/1.0",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref: env.GITHUB_REF,
      }),
    });

    if (response.status === 204) {
      await response.body?.cancel();
      console.log(
        JSON.stringify({
          event: "workflow_dispatched",
          repo: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`,
          workflow: env.GITHUB_WORKFLOW_ID,
          ref: env.GITHUB_REF,
          cron: controller.cron,
          scheduledTime: scheduledIso,
          status: response.status,
        })
      );
      return;
    }

    const errorBody = (await response.text()).slice(0, 500);
    console.error(
      JSON.stringify({
        event: "dispatch_failed",
        repo: `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`,
        workflow: env.GITHUB_WORKFLOW_ID,
        cron: controller.cron,
        scheduledTime: scheduledIso,
        status: response.status,
        errorBody,
      })
    );
    throw new Error(
      `GitHub workflow_dispatch failed with HTTP ${response.status}: ${errorBody}`
    );
  },
} satisfies ExportedHandler<Env>;
