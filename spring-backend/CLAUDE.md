# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Spring Boot 2.7.3 / Java 17 REST backend for "Budget App" (a.k.a. Divvy) — a shared-expense / shopping-list app. Groups of users record `Cart` entries (expenses), split costs, settle balances, and share `ShoppingList`s. This directory (`spring-backend`) is one module of the larger `budget-app` repo (sibling `ionic-frontend` is the client). Cross-module architecture and working rules are in the root `CLAUDE.md`.

Base package: `com.github.svenfran.budgetapp.budgetappbackend` (note: the hyphenated Maven coordinates `com.github.svenfran.budget-app` are invalid as a Java package, hence the divergence).

## Commands

Use the Maven wrapper (`./mvnw` / `mvnw.cmd`). `spring-boot:run` needs a reachable Postgres (see Local Postgres below); the tests start their own database and only need a running Docker daemon.

```bash
./mvnw clean package              # build jar (runs the unit specs only)
./mvnw clean package -DskipTests  # build without tests (what the Dockerfile does)
./mvnw spring-boot:run            # run locally; the plugin forces the 'dev' profile (pom.xml)

./mvnw test                       # unit specs (*Spec) via Surefire — fast, no Docker
./mvnw verify                     # + integration/API specs (*IntegrationSpec, *ApiSpec) via Failsafe — needs Docker; run before every PR

./mvnw test -Dtest=VerificationServiceSpec                                 # single unit spec
./mvnw test "-Dtest=VerificationServiceSpec#Falsches Passwort wird abgelehnt"   # single feature method
./mvnw verify -Dit.test=CartServiceIntegrationSpec -Dtest=NONE -Dsurefire.failIfNoSpecifiedTests=false   # single integration/API spec
```

Surefire runs `**/*Spec.*` except `*IntegrationSpec`/`*ApiSpec`; Failsafe runs those two (both configured in `pom.xml`). `-Dtest` only affects Surefire, `-Dit.test` only Failsafe. Spock/Groovy sources are compiled by the `gmavenplus-plugin`.

## Environment & profiles

- Secrets/config come from environment variables. At startup `BudgetAppApplication.main` loads a `.env` file (via `dotenv-java`, `ignoreIfMissing`) into system properties before Spring starts — so a local `.env` in this directory works the same as real env vars. `.env` is gitignored (never commit it); it holds real secrets (DB, JWT, Brevo), so do not echo its contents into output or commits.
- Properties: there is **no** `application-dev.properties`. `application.properties` is the base file loaded for *every* profile and holds the dev values; `application-prod.properties` only overrides selected keys. Anything prod doesn't override is inherited from the base file, so when adding a dev-only value to `application.properties`, add a prod override too. Prod explicitly sets its own CORS origins, `websocket.url`, `server.address`, `show-sql=false` and quieter log levels (INFO / Security WARN).
- Profiles:
  - `dev` (forced by `spring-boot-maven-plugin` for `spring-boot:run`): port **9090** on `0.0.0.0`, Liquibase context `dev` (loads demo data). Reads `DB_URL`/`DB_USERNAME`/`DB_PASSWORD`.
  - `prod` (forced by the Dockerfile entrypoint; deployed on Railway): port `${PORT:8080}` (Railway injects `PORT`), Liquibase context `prod` with `db.changelog-master-prod.xml`. Reads `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`.
  - `test` (`src/test/resources/application-test.properties`): Liquibase context `test` (schema, no demo data), dummy Brevo sender, fixed dummy `secret_key` (tests never depend on a local `.env`), scheduled jobs off (`app.scheduling.enabled=false`), banner off and log-level overrides (format and library levels: `src/test/resources/logback-test.xml`, see Testing → Logging); used by integration and API specs (see Testing).
- `ddl-auto=none` — schema is owned entirely by Liquibase, never Hibernate.

### Local Postgres

`docker-compose.yml` spins up the local **dev** Postgres the running backend talks to (`docker compose up -d`): host port **5442**, db `postgres`. User/password are taken from `DB_USERNAME`/`DB_PASSWORD` in the (gitignored) `.env`, which Compose reads automatically — never hard-code credentials in the compose file (GitGuardian flags them on PRs). Host port 5442 (mapped to the container's internal 5432) avoids clashing with any Postgres already on host port 5432.

Integration and API specs don't use it: `testsupport/PostgresTestContainer` starts **one** Postgres container per test run via Testcontainers (image set there; no reuse, Ryuk removes it afterwards). No compose file and no extra environment variables are needed — just a running Docker daemon.

## Architecture

Standard layered Spring MVC: **Controller → Service → Repository (Spring Data JPA) → Postgres**, with DTOs at the boundary.

- **Controllers** (`controller/`) are thin; all under `@RequestMapping("/api")` except `AuthenticationController` (`/api/auth`). They delegate to services and return DTOs.
- **Services** (`service/`) hold all business logic. Two service objects are pervasive collaborators — understand them before touching any service:
  - `DataLoaderService` — central loader. `getAuthenticatedUser()` pulls the current user from the `SecurityContext`; `loadGroup`/`loadCart`/etc. fetch entities or throw the appropriate `*NotFoundException`. Services start almost every method by calling these instead of using repositories directly.
  - `VerificationService` — authorization checks (`verifyIsPartOfGroup`, owner checks, etc.). The standard method shape is: load user → load entity → `verificationService.verify…` → do work. Preserve this ordering when adding endpoints.
- **DTOs** (`dto/`) convert from entities, often via a constructor `new XxxDto(entity)` or a dedicated mapper in `service/mapper/`. Entities are never returned from controllers.
- **Entities** (`entity/`): core domain is `User`, `Group`, `Cart`, `Category`, `ShoppingList`, `ShoppingItem`, plus `GroupMembershipHistory`, `CartTemplate`, the auth sessions `AuthSession`/`RefreshToken` (DIV-65), `PasswordResetCode` (DIV-121) and `GroupInvitation` (DIV-125).
- **Exceptions** (`exceptions/`): one checked exception per domain rule. They are translated to HTTP responses centrally in `controller/RestResponseEntityExceptionHandler`. When adding a business rule, add a typed exception and map it there rather than throwing generic errors.

### Cross-cutting concerns

- **Auth** (DIV-65): stateless access token + server-side refresh-token session.
  - **Issuing:** `AuthSessionService` creates sessions and rotates refresh tokens (32 random bytes, stored only as
    HMAC hash via `helper/RefreshTokenHasher`). It also issues the access token through `JwtService` (claims `sub`,
    `deviceId`, `sid`; validity and lifetimes from `config/AuthProperties`, `app.auth.*`).
  - **Validation:** `JwtAuthenticationFilter` → `config/TokenValidator` validates the bearer token per request. The
    session from `sid` must exist, belong to the user, match the `DeviceId` and be neither revoked nor past its
    absolute lifetime; tokens without `sid` are rejected.
  - **Rotation:** `POST /api/auth/refresh` rotates; a reused rotated token within 60 s is rejected without revocation,
    later reuse revokes the session. `AuthSessionService.refresh` returns `RefreshResult` instead of throwing, so a
    revocation commits before the 401.
  - **Logout:** `POST /api/auth/logout` (controller, no Spring `logout()`) revokes by refresh token and/or the `sid` of
    a (possibly expired) bearer token and always answers 200.
  - **401:** unauthenticated requests get 401 `UNAUTHENTICATED` (`config/UnauthenticatedEntryPoint`). A failed login
    stays 403 with an empty body (explicit handler).
  - **Locking:** always user row → session rows (`UserRepository.findByIdForUpdate`/`findByEmailForUpdate`). Login,
    password/e-mail change, password reset (request and confirm) and account deletion lock the user first; refresh
    locks only the session. Password/e-mail change and reset confirmation revoke all sessions of the user, account
    deletion deletes them.
  - **Password reset** (DIV-121): two steps under `/api/auth/password-reset`, facade `PasswordResetService` (not
    transactional), code logic in `PasswordResetCodeService`.
    - `POST /request` answers 202 for known, unknown and deleted addresses alike, also when the mail fails. A 6-digit
      code is mailed first and only then stored as HMAC hash (`helper/PasswordResetCodeHasher`) in
      `password_reset_code` (one row per user, a new code replaces the old one). Password and sessions stay unchanged.
    - `POST /confirm` (`{email, code, newPassword}`) answers 204: new password, code marked used, all sessions revoked
      (`PASSWORD_RESET`), then a confirmation mail after commit (failure only logged). Errors: 400 `INVALID_EMAIL`,
      `INVALID_PASSWORD`, `PASSWORD_RESET_CODE_INVALID` (wrong/expired/used code or unknown address, reason only in the
      log); after 5 failed attempts the code is locked: 429 `TOO_MANY_PASSWORD_RESET_ATTEMPTS` with `Retry-After` until
      it expires. `confirm` returns `PasswordResetResult` instead of throwing, so a counted attempt commits.
    - Rate limit `PasswordResetRateLimiter` (pattern of the login rate limit, same table `login_attempt` with its own
      `RESET_*` scopes; `LoginAttemptScope` order is the lock order): per hour 3/30 requests and 10/50 confirmations per
      address/IP, 429 with `Retry-After`; mode `app.security.password-reset-rate-limit.mode` (prod
      `PASSWORD_RESET_RATE_LIMIT_MODE`, default `ENFORCE`); the per-code lock applies in every mode.
    - Account deletion and a real e-mail change delete an open code (users are anonymized, not deleted). Code validity
      and attempts: `app.security.password-reset.*`. Logs only carry account/IP pseudonyms (`LoginAttemptKeys`).

  Public paths: `/api/auth/**`, `/api/userprofile/password-reset` (legacy reset, retired by DIV-121: answers 410 without
  effect), `GET /api/app/config` (only GET, DIV-152), `/ws/**`, `/wss/**`. CORS allowed origins come from the `app.cors.allowed-origins` property (comma-separated; dev: LAN IPs + localhost:8100 for the Ionic dev server; prod: only `http://localhost` and `https://localhost`, the WebView origins of the Capacitor Android app), injected into `SecurityConfiguration` (`corsConfigurationSource`, applies to all paths via the security filter chain) and `WebSocketConfig` — add new origins there, not in code. `helper/OriginLoggingFilter` logs the `Origin` header of incoming requests.
- **WebSocket / notifications**: STOMP over SockJS (`WebSocketConfig`), endpoint from `websocket.url` — `/ws` in all profiles (`/wss` is still permitted in `SecurityConfiguration` but unused). The handshake is public; authentication happens on STOMP level in `config/WebSocketAuthInterceptor` (clientInboundChannel): CONNECT/STOMP are validated with the same `config/TokenValidator` as the REST filter (principal name = userId), SUBSCRIBE only to `/user/notification/*` and `/notification/health`, SEND is always rejected. Simple broker prefix is only `/notification` (user destination prefix `/user`, app prefix `/app`), heartbeats 10 s/10 s via the `messageBrokerTaskScheduler`. `NotificationService` sends after commit (`TransactionSynchronization`), see root `CLAUDE.md`. The broker message converter uses the injected Spring `ObjectMapper` (never `new ObjectMapper()`), so payloads with `LocalDate`/`Date` serialize like REST; pinned by `WebSocketConfigIntegrationSpec` (DIV-135).
- **Scheduling** (`@EnableScheduling` in `config/SchedulingConfig`, switched off with `app.scheduling.enabled=false` — only the `test` profile does that): cron expressions come from properties so dev runs them aggressively and prod sparingly.
  - `CartService` recurring-cart job (`task.recurringCart.schedule`) — materializes new `Cart`s from active `CartTemplate`s. Recurrence is modeled as a `CartTemplate` (with `RecurrenceType`, `nextExecutionDate`, `active`); a one-off cart has no template (`RecurrenceType.NONE`). See `../docs/sketches` in the repo root.
  - `AuthSessionService` session cleanup (`task.sessionCleanup.schedule`) — sessions that ended more than 7 days ago (with their refresh tokens).
  - `PasswordResetCodeService` code cleanup (`task.passwordResetCleanup.schedule`) — codes expired more than a day ago.
  - `LoginRateLimiter`, `PasswordResetRateLimiter` and `GroupInvitationRateLimiter` (DIV-125) (`task.clearLoginAttempts.schedule`) — expired `login_attempt` windows, each limiter only its own scopes (different window lengths).
  - `NotificationService` has a `@Scheduled(fixedRate = 10000)` sweep.
- **i18n**: `messages.properties` (German, default), `messages_en.properties`, `messages_es.properties`. Locale is resolved from the `Accept-Language` header (`AppLanguageConfig` → `AcceptHeaderLocaleResolver`, supported locales `de`/`en`/`es`, default `Locale.GERMAN`, no system-locale fallback): regional variants map to their language (`en-US` → `en`), unsupported languages fall back to `de`, so `LocaleContextHolder.getLocale()` only ever returns one of the three. A new language needs an entry there plus a `messages_<lang>.properties`. Use the `Translator` component (`translate(key, args...)`) for any user-facing string — services pass message *keys* (e.g. `"categories.default.settlement"`) rather than literals. The spending export (sheet names, CSV headers and file names inside the ZIP) is localized the same way.
- **Email**: Brevo (SendinBlue) via `BrevoMailSenderService` for the password reset code and the confirmation after a reset (DIV-121, keys `email.reset.code.*`/`email.reset.changed.*`), configured by `brevo.*` properties.
- **Statistics** (`StatisticsService`, `GET /api/statistics`, DIV-63): read-only, one `@Transactional(readOnly = true, isolation = REPEATABLE_READ)` snapshot per answer. Without `groupId` it aggregates all groups from `GroupService.getDistinctGroupsByMemberOrOwner()` (each group once; `getGroupsByMemberOrOwner()` itself can return a group twice when the owner is also a member). The calculation is the pure `helper/StatisticsCalculator` in cents with the same definitions as the spending overview. Each answer contains the personal view (top-level fields: carts paid by the user) and `groupView` (DIV-72: timeline and categories over all carts of the selected groups, `cartCount` without settlements, `averagePerCart` HALF_UP to the cent, `memberCount` = distinct owner and member ids of the selected groups); the balance is taken from `SpendingsOverviewService.currentBalanceCents`, which checks no permissions and is therefore package-private. Settlements are recognized by the cart's link (`cart.getSettlement() != null`), not by category name (DIV-74).
- **Spending export** (`GET /api/carts/export?format=XLSX|CSV[&groupId=]`, DIV-68): without `groupId` all groups of the user. `ExportService.loadExportData` builds format-neutral rows (`helper/export/GroupExport`, `CartExportRow`, `MembershipExportRow`) in one `@Transactional(readOnly = true, isolation = REPEATABLE_READ)` snapshot and checks permissions before any byte is written. Two writers turn the same rows into a file: `helper/ExcelWriter` (Apache POI, workbook in memory) and `helper/CsvZipWriter` (ZIP of UTF-8-with-BOM CSV files, formatting and formula-injection guard in `helper/CsvFormatter`). Sheet and folder names for "all groups" come only from `helper/ExportNames.assign` (no ids, a shared counter `(2)` for equal names).
- **Cart creation** (`CartService.addCart`, DIV-73): always creates a new cart — a client-sent `id` is ignored (`cart.setId(null)` after mapping; with an id, `save()` would merge and overwrite an existing, possibly foreign cart without owner check). `CartDtoMapper` keeps the id because `updateCart` needs it. The payer is always the authenticated user; the frontend's "duplicate" is a plain creation without a reference to the source cart.
- **Settlement payments** (`SettlementService`, DIV-74): a payment between two members is a `Settlement` entity (payer, receiver, amount, date) with exactly two linked carts (`cart.settlement_id`): `+amount` for the payer, `-amount` for the receiver. Add/update/delete (`POST …/settlement-payment/add`, `PUT …/settlement-payment/update`, `DELETE …/settlement-payment/delete/{settlementId}` under `/api/carts`) always change both carts in one `@Transactional` method; only the payer may change the receiver. Parties (DIV-109): the acting user must be a current member (owner or member) and payer or receiver; the counterpart may be a former member or deleted user (left, removed, account deleted) as long as they appear in the group's membership history, otherwise 403 `NOT_GROUP_OWNER_OR_MEMBER`. Dates: a current party needs the date within one of its memberships, a former party only on or after the start of its first membership (`VerificationService.verifyDateOnOrAfterFirstMembershipStart`); `details.userId` names the payer before the receiver. The open balance is not checked (overpayment allowed). The former party's cart gets `isDeleted = true` like its other carts (a receiver change sets it from the new receiver; rejoining resets it via `setIsDeletedForCart`). The spending overview's year/month views list a user who was a member in the period **or** has own carts in it (`SpendingsOverviewService.calculateUserTotals`), so a payment by a former member after leaving keeps the period balances at 0. The normal cart endpoints reject settlement carts (409) and the settlement category (400). The settlement category is marked by `Category.settlement` (set when the default categories are created, never taken from the client, kept on rename); `ExportService` shows it in the request language. Locking: update/delete take a row lock on the settlement first (`SettlementRepository.findByIdForUpdate`); membership changes (`GroupService.setIsDeletedForCart`, which rewrites the member's carts) first lock all settlements of the group (`lockAllByGroupId`) — always settlement lock before loading carts. Known limit: adding a settlement takes no group lock, so a concurrent join/leave/account deletion of the counterpart can leave the new cart's `isDeleted` stale (display only, balances unaffected). Group deletion removes settlements after the carts (`deleteByGroupId`).
- **Group invitations** (DIV-125): one non-ended invitation per group in `group_invitation` (partial unique index; rows are ended via `revoked_at`/`revoke_reason`, never overwritten). Code: 8 chars from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, shown as `XXXX-XXXX`, input normalized (case, whitespace, dashes) by `helper/GroupInvitationCodes`. Stored only as HMAC hash (lookup) and AES-256-GCM ciphertext with the group id as AAD (re-display for the owner); both keys derived from `secret_key` — a rotation makes open invitations unreadable, status/create then replace them (`REPLACED`). Codes, hashes and ciphertexts never appear in logs or exception messages.
  - Owner endpoints `GET/POST/DELETE /api/groups/{groupId}/invitation` (`GroupInvitationService`): status 200/204, create 201 (200 with the still active one), revoke 204; valid 7 days (`app.group-invitation.validity`). An owner change revokes the open invitation (`OWNER_CHANGED`); group and account deletion delete them.
  - Any logged-in user: `POST /api/invitations/preview|accept` with `{code}` in the body (never in the URL) via the non-transactional facade `GroupJoinService`: rate limit first (`GroupInvitationRateLimiter`, scopes `INVITE_ACCOUNT` keyed by user id via `LoginAttemptKeys.inviteKeyHash` and `INVITE_IP`; 20/100 per hour shared by preview and accept; prod `GROUP_INVITATION_RATE_LIMIT_MODE`), then normalization, then the transactional logic with the user id only. Errors: 404 `INVITATION_INVALID`, 410 `INVITATION_EXPIRED`, 429 `TOO_MANY_INVITATION_ATTEMPTS`; accept also 403 `MEMBER_ALREADY_EXISTS` (owner or member). Accept returns `GroupSideNavDto` and sends the existing `add-group-member` notification.
  - **Cost-share start** (DIV-134): `group_invitation.cost_share_start` (DATE, nullable; `NULL` = from joining, the behavior of all older codes; `updatable = false`, fixed while the code is valid).
    - Create takes an optional body `{costShareMode: JOIN_DATE|GROUP_START|CUSTOM, costShareStart?, replaceExisting?}`. `GROUP_START` stores `group.startDate`; `CUSTOM` must lie in `[group.startDate, today (UTC)]`. A missing mode, a `CUSTOM` without or outside that range, or a date with another mode → 400 `INVITATION_COST_SHARE_START_INVALID` (checked after the group lock and the owner check, so a non-owner always gets 403).
    - With an active code: no body (older apps) → return it unchanged (200), also a retroactive one; same setting → 200; different setting without `replaceExisting` → 409 `INVITATION_SETTINGS_CONFLICT` with `details.costShareStart` of the active code (key present also when `null`), nothing changed; `replaceExisting: true` → end it (`REPLACED`) and create a new one in the same transaction under the group lock. `GroupInvitationDto` always contains `costShareStart`.
    - Preview and accept determine the joiner's start with the pure `helper/InvitationStartRules` (UTC days, never timestamps), for non-members only (owner and members still get `alreadyMember`/403). First a consistency check of the user's history rows in the group, for every code: an open row, a missing start, an end before the start, a real overlap (rows sorted, compared against the running maximum end; leaving and rejoining on the same day is allowed) or an end after today → 409 `INVITATION_START_INVALID` (WARN log `event=group_invitation_start_invalid` with group, user and reason, never the code; no correction). Then: from joining → today; a fixed day outside `[startDate, today]` → `INVITATION_START_INVALID`; a fixed day on or after `max(startDate, last end)` → `FIXED_DATE` from that day; otherwise `CONFLICT_EARLIER_MEMBERSHIP` from today (never raised to the last end).
    - Preview adds `costShareStart`, `confirmationRequired`, `startResult`, and on a conflict `requestedCostShareStart`/`previousMembershipEnd` (no financial data). Accept takes `{code, confirmedCostShareStart?}` (`GroupInvitationAcceptDto`) and determines the start again after the user and group locks; for a fixed-day code the confirmation must equal the determined start, else 409 `INVITATION_START_CONFIRMATION_REQUIRED` with `details {costShareStart, startResult}` and no change at all; for a from-joining code it is ignored. The confirmation never sets the date.
  - Joining by code is the only way into a group (DIV-129): the former direct add by e-mail, `POST /api/groups/add-new-member`, answers 410 with an empty body and has no effect, for every role and body (still authenticated: 401 without login). Remove it once a minimum app version is enforced.
- **Locking of users and groups** (DIV-125): lock order **users (ascending id) → groups (ascending id) → settlements → carts**. A path that inserts a row with a FK to a user (or changes such a FK column) while holding a group lock must lock that user first: PostgreSQL takes `FOR KEY SHARE` on the referenced user for every FK check, which conflicts with the account deletion's `FOR UPDATE`. New user locks use `DataLoaderService.lockUserNoKeyUpdate` (`FOR NO KEY UPDATE`: waits for account deletion and login, but doesn't block other transactions' FK checks); account deletion, login and password/e-mail changes keep `FOR UPDATE` (`findByIdForUpdate`). A group lock (`loadGroupForUpdate`) must be the first access to that group in the transaction — look ids up as scalars before (`findGroupIdByCodeHash`, `findGroupIdsByOwnerId`/`findGroupIdsByMemberId`).
  - Current paths: join (joiner → group), owner change (both users → group; the new owner must be a current member, else 403 `NOT_GROUP_MEMBER`, DIV-52), `updateGroup` (user → group), account deletion (user → all its groups before any change), `deleteGroup` and the invitation owner endpoints (group only; `created_by_user_id` deliberately has no FK).
  - Known pre-existing gap: settlement update (settlement → receiver FK) vs. account deletion (user → settlements). Concurrency tests: `GroupLifecycleConcurrencyIntegrationSpec`.
  - Join vs. removing a member (DIV-134, verified with `FOR UPDATE NOWAIT` probes and the SQL log in `GroupInvitationConcurrencyIntegrationSpec`): `removeMemberFromGroup` takes no group or user lock (it ends the history row, deletes one `group_members` row, then locks the settlements and updates carts); the only shared resource is the group's settlements, so there is no lock cycle. For the same user, consistency comes from the membership check plus `uq_group_membership_history_open`. Adding `loadGroupForUpdate` to the removal (DIV-161, open: truly concurrent removals of the same user) would serialize both paths and requires revisiting those tests.
  - `removeMemberFromGroup` checks before any change (DIV-53/54/55): owner or the removed user themselves (403 `NOT_GROUP_OWNER`), the caller is part of the group (403 `NOT_GROUP_OWNER_OR_MEMBER`), the removed user is not the owner (by id, also if listed in `members`), is a current member and has an open history row (403 `NOT_GROUP_MEMBER`). The owner cannot leave; they must hand over or delete the group.
- **Group start date** (DIV-132): `Group.startDate` (`group_details.start_date`, DATE NOT NULL, `updatable = false`) is the business start of a group; `dateCreated` stays technical (`date_created` NOT NULL).
  - `POST /api/groups/add` takes an optional `startDate` (`"YYYY-MM-DD"`); default is today's UTC day from the `Clock`, a day after today → 400 `GROUP_START_DATE_INVALID` (legacy text `Group start date must not be in the future`). Past days are allowed. A client-sent group `id` is ignored like for carts. No endpoint changes `startDate` (`updateGroup` ignores it). It is part of `GroupSideNavDto` and therefore of all group DTOs and payloads.
  - The owner's history row starts at `startDate` 00:00 UTC (without `startDate`: now). `addGroup` reads the clock once, so group start and owner start are always the same day.
  - **Invariant:** no membership starts before the group's `startDate`. The lower bound for carts and settlement payments therefore comes from the existing membership check (`DATE_NOT_WITHIN_MEMBERSHIP`); there is no separate start-date check. New paths that write history rows must keep the invariant (the join by code does: a fixed start is checked against `startDate`).
- **Membership history** (`group_membership_history`, DIV-132): every new row gets `created_at` from the `Clock` (technical insert time; rows from before DIV-132 were backfilled with `membership_start`). A partial unique index `uq_group_membership_history_open` allows at most one open row (`membership_end IS NULL`) per group and user. A path that ends a row and opens a new one for the same user (owner change) must flush the ending first: `GroupMembershipHistoryService.finishGroupMembership` uses `saveAndFlush`, otherwise Hibernate may insert before it updates and hit the index. Users have no mapped collection of the history table; write it only via `GroupMembershipHistoryRepository`. A join by code (DIV-134) starts the new row at 00:00 UTC of a fixed start day (possibly in the past), otherwise at the join instant; `created_at` is always the insert time, and closed rows are never changed.
- **Dates**: use `helper/DateUtils` (`toLocalDate`/`toDate`, `NO_END_DATE` = 2999-12-31 as the "open-ended" sentinel) instead of ad-hoc `Date`↔`LocalDate` conversions. Time-dependent logic takes "now" from the injected `Clock` bean (`config/ApplicationConfig`, used by all time-dependent services, incl. `JwtService` for token issuing and the parser's expiry check) rather than `LocalDate.now()`/`new Date()`, so tests can control it.
  - **Calendar days at the API** (DIV-81): business days such as `datePurchased` in `CartDto`/`SettlementPaymentDto` are `LocalDate`, serialized as `"YYYY-MM-DD"`; the entities keep `Date` on a `DATE` column, converted only at the DTO boundary via `DateUtils`. Requests in the legacy format `"YYYY-MM-DDT00:00:00.000Z"` (older app versions) are still accepted and read as that UTC day (pinned in `CartControllerApiSpec`).
  - **Purchase date at most today** (DIV-136): `datePurchased` of carts and settlement payments (add and update) must not be after today's UTC day of the `Clock` (`VerificationService.verifyDatePurchasedNotInFuture`), else 400 `DATE_PURCHASED_IN_FUTURE` (legacy text `Date purchased must not be in the future`). It is checked after the permission and membership checks and before any write, also when the date is unchanged; existing future-dated rows are not corrected. The recurring-cart scheduler is not affected.
  - **The JVM runs in UTC**: `BudgetAppApplication.main` calls `useUtcAsDefaultTimeZone()` first; Surefire and Failsafe start the test JVMs with `-Duser.timezone=UTC` (`pom.xml`). `DateUtils` uses `ZoneId.systemDefault()`, i.e. UTC.
  - Known limits: "today" for recurring carts (scheduler, first occurrence of a new template) is the UTC day, so a user west of UTC may see a preview that differs from the stored next date in the evening; membership start/end are UTC days.
- **Validation**: custom `@ValidEmail` constraint (`validator/`) on auth/user DTOs. New passwords (registration, password change, reset) must have at least 6 characters and no whitespace (JavaScript `\s`, like the app forms): `VerificationService.verifyNewPasswordIsValid` → 400 `INVALID_PASSWORD`; login does not check the rule. Enums such as `RecurrenceType` and `SessionRevokeReason` live in `constants/`.
- **Health**: Spring Actuator exposes only `/actuator/health`.
- **App configuration** (DIV-152): public `GET /api/app/config` (`AppConfigService`, `Cache-Control: no-cache`) returns
  `backendVersion` (from `BuildProperties`, i.e. the `build-info` goal in `pom.xml`; `null` plus a startup WARN only
  in builds without Maven) and `android` (`latestVersion`, `latestVersionCode`, `minSupportedVersionCode`,
  `downloadUrl`; `null` while off). The values come from `config/AndroidUpdateProperties` (`app.android-update.*`):
  dev has example values, test its own, prod only the Railway variables `APP_ANDROID_*` and an allowlist of download
  hosts that stays empty until the website domain is fixed. When on, an invalid or missing value stops the startup.
  Tests: `AndroidUpdatePropertiesSpec`, `AndroidUpdateProfilesSpec` (loads the real profile files), `AppConfigServiceSpec`,
  `AppConfigControllerApiSpec`. When to change the values: `RELEASE.md` → App configuration.

### Database / Liquibase

Schema and seed data are managed by Liquibase, **not** JPA. Changelogs live under `src/main/resources/db/changelog/`:
- `db.changelog-master.xml` (dev/test) and `db.changelog-master-prod.xml` (prod) are the two entry points referenced by the respective profiles.
- Each change is a separate file in `release-1.x/` (`release-2.x/` exists but is still empty), included with explicit `context` attributes. In `db.changelog-master.xml`, schema changesets use `context="dev,test,prod"` and seed/demo-data changesets use `context="dev,!test"` so they load in dev but never in tests. `db.changelog-master-prod.xml` includes everything with `context="prod"` (incl. prod-specific data loads like `carts_prod.csv`).
- Seed data is loaded from CSV files in `src/main/resources/db/data/`.
- To change the schema: add a new timestamped changeset file, then `<include>` it in **both** master changelogs with appropriate contexts. Never edit an already-applied changeset.

## Testing

**Spock/Groovy only.** All tests live under `src/test/groovy/com/github/svenfran/budgetapp/budgetappbackend/`; there is no `src/test/java`. JUnit Jupiter and Mockito are still on the classpath (via `spring-boot-starter-test`), so a `*Test`/`*IT` class compiles — but it **silently never runs**. The suffix decides whether and where a spec runs, so check that the test count went up after adding one.

### Test levels

| Suffix | Base | Runs in | Use for |
|---|---|---|---|
| `*Spec` | `spock.lang.Specification` | `./mvnw test` (Surefire), no Docker | rules, calculations, verifications, mappers, recipient selection, message bundles — no Spring, no DB |
| `*IntegrationSpec` | `testsupport/IntegrationSpec` | `./mvnw verify` (Failsafe) | service flows with transactions, permissions via the real `SecurityContext`, own JPQL queries, Liquibase schema, notification interactions |
| `*ApiSpec` | `IntegrationSpec implements ApiRequests` | `./mvnw verify` (Failsafe) | HTTP status, exception mapping, JSON shape of DTOs, security rules, error-code contract |

Test as low as possible: plain logic as `*Spec`; the database only when queries, transactions or several services together are under test; MockMvc only for what is visible at HTTP level.

Layout: the package mirrors `main` (`controller/`, `service/`, `service/mapper/`, `repository/`, `helper/`, `validator/`), the test kind is in the suffix. `testsupport/` is the only test infrastructure. Feature names are German behavior sentences (`def "Nicht-Mitglied erhält 403"()`).

### `IntegrationSpec` (integration and API specs)

- One Postgres container (`PostgresTestContainer`) and **one Spring context** for all specs. It provides `fixtures`, `testClock`, `mockMvc`, `entityManager`, `loginAs(User)` (sets the `SecurityContext`) and `flushAndClear()` (flush SQL and clear the persistence context, so assertions hit the database).
- `NotificationService` and `EmailSenderService` are `@SpringBean` mocks. Assert notifications as interactions, e.g. `1 * notificationService.sendGroupUpdateNotification(groupId, _)`.
- **No context configuration in individual specs** (`@SpringBean`, `@MockBean`, `@TestPropertySource`, `@DirtiesContext`, an own `@SpringBootTest`): each one starts another context (~26 s). If a spec needs a mock, add it to `IntegrationSpec`.
- Full rules: Groovydoc of `testsupport/IntegrationSpec.groovy`.

### API specs

- `class <ControllerClass>ApiSpec extends IntegrationSpec implements ApiRequests` with `@Autowired ObjectMapper objectMapper` — e.g. `CartControllerApiSpec`.
- Send requests through `send(request, user:, body:)`, never `mockMvc.perform` directly. Omitting `user:` means unauthenticated (the backend answers **401** `UNAUTHENTICATED`); `user: null` fails on purpose, so a permission test can't turn green by accident. `user:` bypasses the token/session check — test token and session behavior with real `Authorization` headers (see `AuthenticationControllerApiSpec`). Read JSON with `json(response)` and Groovy comparisons (`body*.title == ['Pizza']`) instead of `jsonPath`.
- URLs are string literals in the test, not constants from production code (they are the contract with the frontend); path variables via MockMvc URI variables (`get('/api/carts/{id}', id)`); an endpoint called several times gets a private helper in the spec.
- Full rules: Groovydoc of `testsupport/ApiRequests.groovy`.

### Test data

- `TestData` — static, **not persisted**: one valid object per call, every field overridable by named argument (`TestData.user(name: 'ben')`). For unit specs and as building blocks. Auth helpers: `jwt(...)` (optional `sessionId:` for the `sid` claim), `authSession`, `refreshToken`, `issuedSession`; persisted sessions come from `AuthSessionService.createSession` rather than a fixture.
- `Fixtures` — Spring component, **persisted**, consistent scenarios: `fixtures.group(members: [ben])` returns a `GroupScenario` (`group`, `owner`, `members`, `category`) with membership history (`startDate:` sets the group start, default `memberSince:`, so no membership starts before it; an owner listed in `members` gets only the OWNER row); plus `user`, `category`, `cart`, `template`.
- Defaults are valid, names/e-mails unique, dates fixed (`TestData.REFERENCE_DATE` = 2025-06-15; memberships start one year before, `memberSince:` overrides). Values the test asserts on are set in the test, not hidden in defaults.
- Groovy named args go into the first (`Map`) parameter: `fixtures.cart(wg, title: 'Pizza')`.
- No real tokens or personal data. New `TestData`/`Fixtures` methods only with the first test that needs them. Other shared helpers or builders don't exist; a spec may have small private helpers that only shorten its own setup on top of `TestData`/`Fixtures` (e.g. `kauf(...)` in `ShoppingSuggestionRankerSpec`, `zahlung(...)` in `SpendingsOverviewServiceIntegrationSpec`). Anything a second spec needs goes into `TestData`/`Fixtures`.

### Isolation

- **Default: rollback** via the `@Transactional` of `IntegrationSpec`; service and test share one persistence context. Query only your own data (e.g. by group id), never `findAll()`/`count()` — commit specs may leave rows behind. After `flushAndClear()` compare ids, not entities (no `equals` on entities). No `deleteAll()` setup.
- **Commit-dependent** (scheduler jobs, visibility after commit, lazy loading): `@Transactional(propagation = Propagation.NOT_SUPPORTED)` on the spec and `databaseCleaner.truncateAll()` in `setup()`, i.e. clean **before** each feature.

### Time

- Integration/API specs use `testClock` (replaces the production `Clock`; default `TestData.REFERENCE_DATE`, change it with `testClock.today = LocalDate.of(2025, 1, 31)`, reset after every feature). Unit specs use `Clock.fixed(...)`. Never `LocalDate.now()`/`new Date()` in tests.
- Unit and integration runs use the UTC JVM zone (see Dates), independent of the machine's zone.
- Limit: Hibernate `@CreationTimestamp`/`@UpdateTimestamp` (`dateCreated`, `lastUpdate` on `Cart`, `Group`, `ShoppingList`, `ShoppingItem`) still use the system clock — don't assert on them.

### Mocks

- Unit specs: repositories and `DataLoaderService` as `Mock`/`Stub`; `VerificationService`, mappers and `DateUtils` real. Dependencies are passed via the constructor (`new XyzService(Mock(...), …)`); `src/main` uses constructor injection only (no `@Autowired` fields).
- Integration/API specs: everything real except the two `@SpringBean` mocks above.

### Spock pitfalls

- Conditions inside `if` blocks or closures need `assert` (or `every`), otherwise they check nothing. Every `where:` column must be used.
- **Prefer ids and DTOs in conditions** — when a condition fails, Spock renders every sub-expression, and ids keep the failure output readable. Extract ids first (`def annaId = anna.id`) or assign the value to a variable in `then:` and compare that. Example: `service/SpendingsOverviewServiceIntegrationSpec.groovy`.
- **Entity `toString`** only prints the entity's own scalars and the ids of its `@ManyToOne` references (`entity/EntityToStringSpec`, `EntityToStringIntegrationSpec`). Never print collections, lazy associations or secrets (password, token values) in a new `toString`: a `User` ↔ `Group` cycle throws a `StackOverflowError` in the Surefire/Failsafe listener, which **swallows** the failure (exit 0, one test fewer in the report), and a lazy association triggers queries or a `LazyInitializationException`.
- No reflection on private methods, no empty specs.

### Logging

Every spec logs what it does, so a run can be followed without a debugger. INFO, about 5 lines per iteration; full bodies and large objects only on **DEBUG**. References: `controller/SpendingsOverviewControllerApiSpec.groovy` (API), `service/CartServiceIntegrationSpec.groovy` (integration), `service/RecurringCartsIntegrationSpec.groovy` (commit-dependent, `void` job).

**Central — specs don't repeat it:**
- `testsupport/FeatureLoggingExtension` (global Spock extension, registered in `src/test/resources/META-INF/services/org.spockframework.runtime.extension.IGlobalExtension`) logs `>> <feature/iteration name>` before every iteration of every spec (unit, integration, API), with the spec class as logger. The name is logged unfiltered: **no secret values as `#param` in feature names** — use a property of the case instead (`(gefunden: #gefunden)`, not the token value).
- `ApiRequests.send` logs one INFO line per request: `<METHOD> <URI>[?query] <auth> -> <status>`, e.g. `GET /api/spendings/13/2025 als User 22 -> 200`. Auth is `als User <id>` (`user:`), `mit Bearer-Token` (an `Authorization` header set by the spec; the value is never logged) or `ohne Anmeldung`. On DEBUG it logs `Request-Body:`/`Response-Body:` (UTF-8): every JSON field whose name contains `token` or `password` (any case, nested) becomes `"***"`, in request bodies also `code` (reset/invitation code); in responses `code` only when its value is not an error code (`[A-Z]+(_[A-Z]+)*`), so invitation codes are masked and error codes stay readable; unreadable JSON is replaced by a hint, plain-text error messages stay as they are. Headers are not logged.

**Per feature (integration and API specs):**
- SLF4J in the spec: `private static final Logger LOG = LoggerFactory.getLogger(XyzSpec)`.
- End of `given:` (after `flushAndClear()`, ids taken before): `LOG.info('Szenario: …')` with ids and the test data the feature checks. It maps user ids to roles (`Gruppe 13, Owner 22, Mitglied 21`) — the request line only shows the user id — and for Bearer requests says whom the token was issued for. Add `testClock.today` where time matters.
- `when:`, integration: one line per call under test with its result, e.g. `cartService.updateCartAndTemplateIfValid(Cart 13: amount 60.00) -> title Einkauf, amount 60.0`. API: the request logs itself; add `LOG.info('Antwort: …')` with the checked values or the error message (parse the body in `when:`).
- Exception features: the call line goes **before** the call and states the expectation (`…, erwartet UserNotFoundException`); `thrown()` stays as it is.
- `expect:` with a call under test (integration specs): use `when:` (call once, keep the result in a variable, log it) + `then:` (same condition on the variable). API specs may keep `send(...).status == …` in `expect:` — the request line is logged centrally.
- `void` calls whose result is read in `then:`: move the existing leading result queries (assignments such as `def saved = cartRepository.findById(...)`) to the end of `when:` and log them there. Only assignments, conditions stay in `then:`; keep the order of queries and `flushAndClear()`; no extra queries just for logging (then log `… aufgerufen` and the start state in the scenario); lazy associations stay in `then:` (matters in commit-dependent specs).
- Never log in `then:`/`expect:` — statements there are conditions.
- Log ids, numbers, enum values and DTO fields — never secrets (token, password values) or entities with collections or lazy associations (see Spock pitfalls above). Entity `toString` texts only on DEBUG.

**Unit specs** log nothing themselves; the central `>>` line is enough.
- Where to read it: the Maven/CI console, and per test case in `<system-out>` of the XML report `TEST-<fully.qualified.Spec>.xml` (`target/surefire-reports/` for unit specs, `target/failsafe-reports/` for integration and API specs). As a plain file per spec: add `-Dmaven.test.redirectTestOutputToFile=true` → `<fully.qualified.Spec>-output.txt` in the same directory (console stays empty). In IntelliJ, select the feature in the test tree. Full bodies: add `-Dlogging.level.com.github.svenfran.budgetapp.budgetappbackend=DEBUG` (or `….controller=DEBUG` for the API specs only).
- Configuration:
  - `src/test/resources/logback-test.xml` holds the line format and the library levels (root INFO; Spring test bootstrap/`TransactionContext`, Liquibase, Testcontainers on WARN). Logback loads it on its first initialization, so it covers unit specs and the Spring test bootstrap too; Spring Boot reloads it at context start and then applies `logging.level.*` from the properties on top. New library levels go into the XML.
  - `application-test.properties` only holds what must override `application.properties` (app package INFO instead of TRACE, Spring Security WARN instead of DEBUG) plus `spring.main.banner-mode=off`. A logger set there wins over the XML in Spring specs — don't set the same logger in both places. `logging.pattern.console` has no effect (own appender).
- Line format without colors, date, PID or thread: `11:56:17.976 INFO  SpendingsOverviewControllerApiSpec : …`; stack traces in full.
- DEBUG: `-Dlogging.level.<package>=DEBUG` works in integration and API specs. Unit specs (no Spring) only read the XML — change the level there locally.
- Not suppressible by logging: Liquibase 4.9 prints `Running Changeset: …` (one line per changeset, once per run) straight to stdout.

### Error-code contract

Every exception mapped in `RestResponseEntityExceptionHandler` has a code (`constants/ApiErrorCode`, map `ERROR_CODES`; exceptions with per-instance code or details implement `exceptions/ApiErrorInfo`, e.g. `DatePurchasedNotWithinMembershipPeriodException` with `details.userId`). With the request header `X-Error-Format: json` the body is `dto/ApiErrorDto` `{ code, message, details? }`; without it the body stays the old plain text — older app versions evaluate that text. `RestResponseEntityExceptionHandlerSpec` pins that every class of the status handlers has its expected code. The cases the frontend evaluates (M1, M5, M8, M9, M11, M12 from DIV-136, X1–X3, S1, R1, P1–P2, U1–U2, I1–I4, I5–I8 from DIV-134 for S4/DIV-135, G1 from DIV-133 and G2–G3 from DIV-162: frontend location, status, code, legacy text, covering spec; M2–M4 were dropped with the e-mail add in DIV-129) are listed in the Groovydoc of `controller/CartControllerApiSpec.groovy`; each one has an API test with the header (code) and one without (exact legacy text; the legacy content type is pinned in `GroupControllerApiSpec`). When you change a code or a legacy text, or the frontend evaluates a new code, update the tests and the list. The legacy texts can only be dropped once a minimum app version is enforced.

### Reference specs

| Kind | Spec |
|---|---|
| Unit | [`service/VerificationServiceSpec.groovy`](src/test/groovy/com/github/svenfran/budgetapp/budgetappbackend/service/VerificationServiceSpec.groovy) |
| Integration with fixtures (rollback) | [`service/CartServiceIntegrationSpec.groovy`](src/test/groovy/com/github/svenfran/budgetapp/budgetappbackend/service/CartServiceIntegrationSpec.groovy) |
| Commit-dependent integration + `testClock` | [`service/RecurringCartsIntegrationSpec.groovy`](src/test/groovy/com/github/svenfran/budgetapp/budgetappbackend/service/RecurringCartsIntegrationSpec.groovy) |
| API (MockMvc) + error-code contract | [`controller/CartControllerApiSpec.groovy`](src/test/groovy/com/github/svenfran/budgetapp/budgetappbackend/controller/CartControllerApiSpec.groovy) |

### Test counts

PRs state the test count before/after. The Surefire/Failsafe reports count a data-driven Spock feature as its iterations **plus one** — compare like with like (or convert to iterations). Reports of earlier runs stay in `target/` until `clean`. If IntelliJ is open on the project, it can wipe `target/` during `verify` (`ClassNotFoundException` for an unchanged spec) — rerun once before debugging.
