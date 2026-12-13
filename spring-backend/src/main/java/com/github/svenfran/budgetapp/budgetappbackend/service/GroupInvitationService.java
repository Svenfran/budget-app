package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.CostShareMode;
import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationStartResult;
import com.github.svenfran.budgetapp.budgetappbackend.dto.CreateGroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationPreviewDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupSideNavDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupInvitation;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationDecryptionException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidInvitationCostShareStartException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvitationSettingsConflictException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvitationStartConfirmationRequiredException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvitationStartInvalidException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.MemberAlreadyExistsException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.DateUtils;
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes;
import com.github.svenfran.budgetapp.budgetappbackend.helper.InvitationStartRules;
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository;
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupMembershipHistoryRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Date;
import java.util.HashSet;
import java.util.Objects;
import java.util.Optional;

/**
 * Einladungen einer Gruppe verwalten (DIV-125): Status lesen, erstellen, widerrufen – nur der aktuelle Owner (Admin);
 * außerdem Vorschau und Beitritt per Code für jeden angemeldeten Nutzer (aufgerufen über die Fassade
 * {@link GroupJoinService}, die das Rate-Limit zählt und den Code normalisiert).
 * <p>
 * Ablauf jeder Methode: angemeldeten Nutzer laden → Gruppe sperren ({@code loadGroupForUpdate}, erster Gruppenzugriff
 * der Transaktion) → Owner prüfen → Arbeit. Die Gruppensperre serialisiert alle Einladungsänderungen einer Gruppe; der
 * partielle Unique-Index (höchstens eine nicht beendete Einladung je Gruppe) ist zusätzliche Absicherung.
 * <p>
 * Erstellen ist idempotent: Eine aktive Einladung wird zurückgegeben ({@code created == false}). Eine abgelaufene oder
 * nicht mehr entschlüsselbare (F4, z. B. nach Rotation von {@code secret_key}) wird mit {@code REPLACED} beendet und
 * durch eine neue ersetzt; der Status behandelt eine nicht entschlüsselbare Einladung wie „keine aktive“. Codes,
 * Hashes und Ciphertexte werden nie geloggt.
 */
@Service
public class GroupInvitationService {

    private static final Logger LOG = LoggerFactory.getLogger(GroupInvitationService.class);

    /** Höchstens so viele Ziehungen bei Hash-Kollision mit einer vorhandenen Einladung (praktisch unerreichbar). */
    static final int MAX_CODE_ATTEMPTS = 5;

    private static final String VALIDITY_PROPERTY = "app.group-invitation.validity";

    private final GroupInvitationRepository invitationRepository;
    private final GroupInvitationCodes codes;
    private final DataLoaderService dataLoaderService;
    private final VerificationService verificationService;
    private final GroupService groupService;
    private final NotificationService notificationService;
    private final GroupMembershipHistoryRepository historyRepository;
    private final Clock clock;
    private final Duration validity;

    public GroupInvitationService(GroupInvitationRepository invitationRepository, GroupInvitationCodes codes,
                                  DataLoaderService dataLoaderService, VerificationService verificationService,
                                  GroupService groupService, NotificationService notificationService,
                                  GroupMembershipHistoryRepository historyRepository,
                                  Clock clock, @Value("${" + VALIDITY_PROPERTY + "}") String validity) {
        this.invitationRepository = invitationRepository;
        this.codes = codes;
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.groupService = groupService;
        this.notificationService = notificationService;
        this.historyRepository = historyRepository;
        this.clock = clock;
        this.validity = parseValidity(validity);
    }

    /** Ergebnis von {@link #createInvitation}: die aktive Einladung und ob sie neu erstellt wurde. */
    public record CreatedInvitation(GroupInvitationDto invitation, boolean created) {
    }

    /** Aktive Einladung der Gruppe oder leer (keine, abgelaufen oder nicht entschlüsselbar). */
    @Transactional(rollbackFor = Exception.class)
    public Optional<GroupInvitationDto> getActiveInvitation(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var group = loadOwnedGroupForUpdate(groupId);
        var now = now();
        var open = invitationRepository.findFirstByGroupIdAndRevokedAtIsNull(group.getId());
        if (open.isEmpty() || !open.get().isActiveAt(now)) {
            return Optional.empty();
        }
        try {
            return Optional.of(toDto(open.get()));
        } catch (GroupInvitationDecryptionException e) {
            endUnreadable(open.get(), now);
            return Optional.empty();
        }
    }

    /**
     * Legacy-Aufruf ohne Body (ältere Apps): wie {@link #createInvitation(Long, CreateGroupInvitationDto)} mit
     * {@code null}. Eigene {@code @Transactional}, weil der interne Aufruf am Proxy vorbeigeht.
     */
    @Transactional(rollbackFor = Exception.class)
    public CreatedInvitation createInvitation(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        try {
            return createInvitation(groupId, null);
        } catch (InvalidInvitationCostShareStartException | InvitationSettingsConflictException e) {
            // ohne Body nicht erreichbar
            throw new IllegalStateException(e);
        }
    }

    /**
     * Gibt die aktive Einladung zurück oder erstellt eine neue (7 Tage gültig). Beteiligungsbeginn (DIV-134, R2 Kap. 7.3),
     * Reihenfolge: Gruppensperre → Owner → Body prüfen und auflösen → aktiven Code bewerten.
     * <ul>
     *   <li>Ohne Body (ältere Apps): ein aktiver Code wird immer unverändert zurückgegeben, sonst ein neuer „ab Beitritt“.</li>
     *   <li>Mit Body und aktivem Code: gleiche Einstellung → zurückgeben; abweichend ohne {@code replaceExisting} → 409,
     *       nichts ändern; mit {@code replaceExisting} → beenden ({@code REPLACED}) und neu erstellen, in dieser
     *       Transaktion unter der Gruppensperre (K3).</li>
     *   <li>Abgelaufener oder nicht entschlüsselbarer Code: wie bisher ersetzen.</li>
     * </ul>
     */
    @Transactional(rollbackFor = Exception.class)
    public CreatedInvitation createInvitation(Long groupId, CreateGroupInvitationDto body)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException,
            InvalidInvitationCostShareStartException, InvitationSettingsConflictException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroupForUpdate(groupId);
        verificationService.verifyIsGroupOwner(user, group);
        var now = now();
        var requestedStart = body == null ? null : requestedCostShareStart(body, group, now.toLocalDate());
        var replaceExisting = body != null && Boolean.TRUE.equals(body.getReplaceExisting());

        var open = invitationRepository.findFirstByGroupIdAndRevokedAtIsNull(group.getId());
        if (open.isPresent()) {
            var invitation = open.get();
            if (invitation.isActiveAt(now)) {
                try {
                    var active = toDto(invitation);
                    if (body == null || (!replaceExisting
                            && Objects.equals(invitation.getCostShareStart(), requestedStart))) {
                        return new CreatedInvitation(active, false);
                    }
                    if (!replaceExisting) {
                        throw new InvitationSettingsConflictException(invitation.getCostShareStart());
                    }
                    invitationRepository.revokeOpenByGroupId(group.getId(), now, InvitationRevokeReason.REPLACED);
                    LOG.info("event=group_invitation_replaced invitationId={} groupId={} reason=replace_requested",
                            invitation.getId(), group.getId());
                } catch (GroupInvitationDecryptionException e) {
                    endUnreadable(invitation, now);
                }
            } else {
                // abgelaufen: per Update-Query beenden, damit der partielle Index die neue Zeile sofort zulässt
                invitationRepository.revokeOpenByGroupId(group.getId(), now, InvitationRevokeReason.REPLACED);
                LOG.info("event=group_invitation_replaced invitationId={} groupId={} reason=expired",
                        invitation.getId(), group.getId());
            }
        }

        var code = newUniqueCode();
        var invitation = new GroupInvitation();
        invitation.setGroupId(group.getId());
        invitation.setCodeHash(codes.hash(code));
        invitation.setCodeEncrypted(codes.encrypt(group.getId(), code));
        invitation.setCreatedByUserId(user.getId());
        invitation.setCreatedAt(now);
        invitation.setExpiresAt(now.plus(validity));
        invitation.setCostShareStart(requestedStart);
        invitationRepository.save(invitation);
        LOG.info("event=group_invitation_created invitationId={} groupId={} userId={} expiresAt={} costShareStart={}",
                invitation.getId(), group.getId(), user.getId(), invitation.getExpiresAt(), requestedStart);
        return new CreatedInvitation(toDto(invitation, code), true);
    }

    /** Widerruft die offene Einladung der Gruppe; ohne offene Einladung passiert nichts. */
    @Transactional(rollbackFor = Exception.class)
    public void revokeInvitation(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var group = loadOwnedGroupForUpdate(groupId);
        var revoked = invitationRepository.revokeOpenByGroupId(group.getId(), now(), InvitationRevokeReason.REVOKED);
        if (revoked > 0) {
            LOG.info("event=group_invitation_revoked groupId={} reason=REVOKED", group.getId());
        }
    }

    /**
     * Vorschau der Gruppe zu einem normalisierten Code (DIV-125, AK4): nur Name, Owner-Name, Währung, Mitgliederzahl,
     * Ablauf und ob der Nutzer schon dazugehört. Momentaufnahme ohne Sperre; die verbindliche Prüfung macht der Beitritt.
     * Den Nutzer lädt diese Transaktion selbst (die Fassade übergibt nur die ID).
     * <p>
     * DIV-134: für Nicht-Mitglieder zusätzlich der ermittelte Beteiligungsbeginn ({@link #resolveStart}); nicht
     * ermittelbar → 409 wie beim Beitritt. Keine Finanzdaten.
     */
    @Transactional(readOnly = true, rollbackFor = Exception.class)
    public GroupInvitationPreviewDto preview(String normalizedCode, Long userId)
            throws UserNotFoundException, InvalidGroupInvitationException, GroupInvitationExpiredException,
            InvitationStartInvalidException {
        var user = dataLoaderService.loadUser(userId);
        var invitation = invitationRepository.findByCodeHash(codes.hash(normalizedCode))
                .orElseThrow(InvalidGroupInvitationException::new);
        var now = clock.instant();
        if (!invitation.isActiveAt(LocalDateTime.ofInstant(now, ZoneOffset.UTC))) {
            throw new GroupInvitationExpiredException();
        }
        Group group;
        try {
            group = dataLoaderService.loadGroup(invitation.getGroupId());
        } catch (GroupNotFoundException e) {
            throw new InvalidGroupInvitationException();
        }
        var ownerId = group.getOwner().getId();
        var memberIds = new HashSet<Long>();
        memberIds.add(ownerId);
        group.getMembers().forEach(member -> memberIds.add(member.getId()));
        var alreadyMember = memberIds.contains(user.getId());
        var dto = new GroupInvitationPreviewDto(group.getName(), group.getOwner().getName(),
                group.getCurrencyCode().name(), memberIds.size(), invitation.getExpiresAt().toInstant(ZoneOffset.UTC),
                alreadyMember);
        if (!alreadyMember) {
            var start = resolveStart(group, invitation, user.getId(), utcDay(now));
            dto.setCostShareStart(start.effectiveStart());
            dto.setConfirmationRequired(start.confirmationRequired());
            dto.setStartResult(start.startResult());
            dto.setRequestedCostShareStart(start.requestedStart());
            dto.setPreviousMembershipEnd(start.previousMembershipEnd());
        }
        return dto;
    }

    /**
     * Beitritt per normalisiertem Code (DIV-125). Festgelegter Ablauf (Sperrprotokoll Nutzer → Gruppe → Settlements →
     * Carts, siehe Implementierungsplan):
     * <ol>
     *   <li>Beitretenden Nutzer sperren ({@code FOR NO KEY UPDATE}: serialisiert Beitritte desselben Nutzers und wartet
     *       auf eine laufende Kontolöschung, blockiert aber keine FK-Prüfung, z. B. einen Settlement-Empfängerwechsel)
     *       und danach prüfen, dass er noch der angemeldete Nutzer ist (Konto nicht inzwischen gelöscht).</li>
     *   <li>Nur die Gruppen-ID zum Code ermitteln (skalar, keine Entity vor der Sperre).</li>
     *   <li>Gruppe sperren – erster Gruppenzugriff der Transaktion; gelöschte Gruppe → ungültiger Code.</li>
     *   <li>Einladung erst jetzt als Entity laden und prüfen: abgelaufen/widerrufen → 410.</li>
     *   <li>Owner oder Mitglied (per ID) → {@link MemberAlreadyExistsException}.</li>
     *   <li>DIV-134: Beteiligungsbeginn unter den Sperren neu ermitteln ({@link #resolveStart}, nicht ermittelbar →
     *       409); bei festem Datum muss {@code confirmedCostShareStart} genau dem ermittelten Beginn entsprechen, sonst
     *       {@link InvitationStartConfirmationRequiredException}. Bei „ab Beitritt“ wird die Bestätigung ignoriert.</li>
     *   <li>Mitglied aufnehmen (Historie ab dem ermittelten Beginn: festes Datum 00:00 UTC, sonst der Beitrittszeitpunkt), bestehende Notification {@code add-group-member} (nach Commit, nicht an den
     *       Beitretenden), Antwort wie ein Eintrag der Seitenleiste.</li>
     * </ol>
     * Jede Exception rollt die Transaktion vollständig zurück.
     */
    @Transactional(rollbackFor = Exception.class)
    public GroupSideNavDto join(String normalizedCode, Long userId, LocalDate confirmedCostShareStart)
            throws UserNotFoundException, InvalidGroupInvitationException, GroupInvitationExpiredException,
            MemberAlreadyExistsException, InvitationStartInvalidException, InvitationStartConfirmationRequiredException {
        dataLoaderService.lockUserNoKeyUpdate(userId);
        dataLoaderService.verifyStillAuthenticatedUser(userId);
        var user = dataLoaderService.loadUser(userId);

        var hash = codes.hash(normalizedCode);
        var groupId = invitationRepository.findGroupIdByCodeHash(hash).orElseThrow(InvalidGroupInvitationException::new);
        Group group;
        try {
            group = dataLoaderService.loadGroupForUpdate(groupId);
        } catch (GroupNotFoundException e) {
            throw new InvalidGroupInvitationException();
        }
        var invitation = invitationRepository.findByCodeHash(hash)
                .filter(found -> found.getGroupId().equals(groupId))
                .orElseThrow(InvalidGroupInvitationException::new);
        var now = clock.instant();
        if (!invitation.isActiveAt(LocalDateTime.ofInstant(now, ZoneOffset.UTC))) {
            throw new GroupInvitationExpiredException();
        }
        var alreadyMember = group.getOwner().getId().equals(userId)
                || group.getMembers().stream().anyMatch(member -> member.getId().equals(userId));
        if (alreadyMember) {
            throw new MemberAlreadyExistsException("Member already exists");
        }

        var start = resolveStart(group, invitation, userId, utcDay(now));
        if (start.confirmationRequired() && !start.effectiveStart().equals(confirmedCostShareStart)) {
            LOG.info("event=group_invitation_start_confirmation_required invitationId={} groupId={} userId={} "
                            + "startResult={} effectiveStart={} confirmed={}", invitation.getId(), group.getId(), userId,
                    start.startResult(), start.effectiveStart(), confirmedCostShareStart);
            throw new InvitationStartConfirmationRequiredException(start.effectiveStart(), start.startResult());
        }
        var membershipStart = start.startResult() == InvitationStartResult.FIXED_DATE
                ? DateUtils.toDate(start.effectiveStart())
                : Date.from(now);

        var groupMembersDto = groupService.addMemberInternal(group, user, membershipStart);
        notificationService.sendGroupMemberAddedNotification(group.getId(), groupMembersDto);
        LOG.info("event=group_invitation_accepted invitationId={} groupId={} userId={} startResult={} effectiveStart={}",
                invitation.getId(), group.getId(), userId, start.startResult(), start.effectiveStart());
        return new GroupSideNavDto(group);
    }

    /** Beitritt ohne Bestätigung (Codes „ab Beitritt“); wie {@link #join(String, Long, LocalDate)} mit {@code null}. */
    @Transactional(rollbackFor = Exception.class)
    public GroupSideNavDto join(String normalizedCode, Long userId)
            throws UserNotFoundException, InvalidGroupInvitationException, GroupInvitationExpiredException,
            MemberAlreadyExistsException, InvitationStartInvalidException, InvitationStartConfirmationRequiredException {
        return join(normalizedCode, userId, null);
    }

    /**
     * Beteiligungsbeginn eines Nicht-Mitglieds für diesen Code (DIV-134, E19) aus seiner Historie in der Gruppe; im
     * Beitritt nach den Sperren aufgerufen. Nicht ermittelbar → Log (Gruppe, Nutzer, Grund; nie der Code) und
     * {@link InvitationStartInvalidException}; die Historie wird nicht korrigiert.
     */
    private InvitationStartRules.StartResolution resolveStart(Group group, GroupInvitation invitation, Long userId,
                                                             LocalDate today) throws InvitationStartInvalidException {
        var periods = historyRepository.findByGroupIdAndUserId(group.getId(), userId).stream()
                .map(row -> new InvitationStartRules.Period(utcDayOrNull(row.getMembershipStart()),
                        utcDayOrNull(row.getMembershipEnd())))
                .toList();
        var start = InvitationStartRules.resolve(invitation.getCostShareStart(), group.getStartDate(), today, periods);
        if (start.isInvalid()) {
            LOG.warn("event=group_invitation_start_invalid invitationId={} groupId={} userId={} reason={}",
                    invitation.getId(), group.getId(), userId, start.invalidReason().logValue());
            throw new InvitationStartInvalidException();
        }
        return start;
    }

    private static LocalDate utcDayOrNull(Date date) {
        return date == null ? null : DateUtils.toLocalDate(date);
    }

    private static LocalDate utcDay(Instant instant) {
        return LocalDate.ofInstant(instant, ZoneOffset.UTC);
    }

    /**
     * Gewünschter Beteiligungsbeginn aus dem Body (DIV-134, P-2 streng): {@code null} = ab Beitritt. Fehlender Modus,
     * {@code CUSTOM} ohne Datum bzw. außerhalb {@code [group.startDate, today]} oder ein Datum zu einem anderen Modus → 400.
     */
    private static LocalDate requestedCostShareStart(CreateGroupInvitationDto body, Group group, LocalDate today)
            throws InvalidInvitationCostShareStartException {
        var mode = body.getCostShareMode();
        var date = body.getCostShareStart();
        if (mode == null || (mode != CostShareMode.CUSTOM && date != null)) {
            throw new InvalidInvitationCostShareStartException();
        }
        return switch (mode) {
            case JOIN_DATE -> null;
            case GROUP_START -> group.getStartDate();
            case CUSTOM -> {
                if (date == null || date.isBefore(group.getStartDate()) || date.isAfter(today)) {
                    throw new InvalidInvitationCostShareStartException();
                }
                yield date;
            }
        };
    }

    private Group loadOwnedGroupForUpdate(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroupForUpdate(groupId);
        verificationService.verifyIsGroupOwner(user, group);
        return group;
    }

    /** F4: nicht entschlüsselbare Einladung beenden (per Update-Query, wirkt sofort für den partiellen Index). */
    private void endUnreadable(GroupInvitation invitation, LocalDateTime now) {
        invitationRepository.revokeOpenByGroupId(invitation.getGroupId(), now, InvitationRevokeReason.REPLACED);
        LOG.warn("event=group_invitation_replaced invitationId={} groupId={} reason=unreadable",
                invitation.getId(), invitation.getGroupId());
    }

    private String newUniqueCode() {
        for (int attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
            var code = codes.newCode();
            if (!invitationRepository.existsByCodeHash(codes.hash(code))) {
                return code;
            }
        }
        throw new IllegalStateException("no unique group invitation code after " + MAX_CODE_ATTEMPTS + " attempts");
    }

    private GroupInvitationDto toDto(GroupInvitation invitation) {
        return toDto(invitation, codes.decrypt(invitation.getGroupId(), invitation.getCodeEncrypted()));
    }

    private static GroupInvitationDto toDto(GroupInvitation invitation, String code) {
        return new GroupInvitationDto(GroupInvitationCodes.format(code),
                invitation.getCreatedAt().toInstant(ZoneOffset.UTC), invitation.getExpiresAt().toInstant(ZoneOffset.UTC),
                invitation.getCostShareStart());
    }

    private LocalDateTime now() {
        return LocalDateTime.ofInstant(clock.instant(), ZoneOffset.UTC);
    }

    private static Duration parseValidity(String value) {
        Duration parsed;
        try {
            parsed = DurationStyle.detectAndParse(value);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new IllegalStateException(VALIDITY_PROPERTY + " is not a duration: '" + value + "'");
        }
        if (parsed.isNegative() || parsed.isZero()) {
            throw new IllegalStateException(VALIDITY_PROPERTY + " must be > 0 but was '" + value + "'");
        }
        return parsed;
    }
}
