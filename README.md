# Homelab as Code

I keep Compose files and service notes here. Core services are separate from media and tools so a routine update doesn't take down something I need to recover the lab.

- [`Docker-Critical`](Docker-Critical/): networking, sign-in, and home automation.
- [`Docker-NonCritical`](Docker-NonCritical/): media and other apps that can wait if they break.

## How I run it

Forgejo holds the config and runs CI. Dockhand manages the stacks that have moved over; some older stacks still use Forgejo deployment workflows. OpenBao supplies secrets where those stacks are wired for it. Before changing a service, check what deploys it so two systems don't try to take over the same stack.

The current setup has moved the AI services into a dedicated stack, switched n8n to a SQLite-backed runtime, and moved Wazuh back to upstream images. The Compose examples here don't cover all of those changes yet.

Start with the service directory. Set your own paths, hostnames, and secrets before running anything. For task automation, see the [workflow notes](development/task-automation/README.md).
