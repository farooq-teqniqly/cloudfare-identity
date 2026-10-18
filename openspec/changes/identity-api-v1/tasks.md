## 1. Foundation

- [x] 1.1 #7 Worker scaffold serves GET /api/version
- [x] 1.2 #8 D1 schema with enforced cardinalities

## 2. Provisioning

- [x] 2.1 #9 Operator provisioning: register an application and its roles
- [x] 2.2 #10 Operator provisioning: add a login, user, and access (user and login created atomically in one D1 batch)
- [x] 2.3 #32 Operator runner: apply registerApplication and provisionUser to the real D1 database from a git-ignored JSON file

## 3. Resolving a login

- [x] 3.1 #11 App credential gate returns 404 before token evaluation (secret named <CALLER>_INTERNAL_KEY, e.g. ADMIN_INTERNAL_KEY)
- [x] 3.2 #12 Token verification against Access keys with caching
- [x] 3.3 #13 GET /v1/identity resolves a login to user and role

## 4. Trainfree and deploy

- [ ] 4.1 #14 Register Trainfree.Admin (and Trainfree.Workout once its audience exists) and load its identities with parity (depends on 2.3)
- [x] 4.2 #15 Deploy pipeline verifies the deployed build stamp
