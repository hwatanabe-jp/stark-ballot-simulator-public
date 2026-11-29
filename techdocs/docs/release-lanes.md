# Application delivery

Each target has one operator-started pipeline. Source selects the exact commit. The image build checks the mapped ImageID, scans and signs the x86_64 runtime, and passes a digest-pinned URI to Plan. Apply uses the saved file, Static publishes the checked frontend, and Smoke verifies the published function. Normal develop also verifies one production proof and requires rejection of a modified seal. Production requires one approval before Apply.

The administrator applies Bootstrap and Foundation locally from reviewed saved plans. Foundation owns networking, the image repository, its separate build cache and signing. [Terraform and deployment management](https://specs.stark-ballot-sim.hwatanabe.dev/aws/terraform.html)
