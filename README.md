# Homelab as Code

This is where I keep the Compose files and notes for my homelab. I split services into two groups so I can work on the media and utility stuff without touching the core services.

- [`Docker-Critical`](Docker-Critical/): core services like networking, sign-in, and home automation.
- [`Docker-NonCritical`](Docker-NonCritical/): media, tools, and other apps that can wait if something breaks.

Start with the Compose file for the service you're interested in. Set your own paths, hostnames, and secrets before running it. These aren't drop-in configs.

For task automation, see the [workflow notes](development/task-automation/README.md).
