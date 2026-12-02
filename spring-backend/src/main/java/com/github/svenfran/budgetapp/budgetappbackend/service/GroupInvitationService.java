package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationPreviewDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupSideNavDto;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupInvitation;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationDecryptionException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.MemberAlreadyExistsException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes;
import com.github.svenfran.budgetapp.budgetappbackend.repository.GroupInvitationRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.HashSet;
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
    private final Clock clock;
    private final Duration validity;

    public GroupInvitationService(GroupInvitationRepository invitationRepository, GroupInvitationCodes codes,
                                  DataLoaderService dataLoaderService, VerificationService verificationService,
                                  GroupService groupService, NotificationService notificationService,
                                  Clock clock, @Value("${" + VALIDITY_PROPERTY + "}") String validity) {
        this.invitationRepository = invitationRepository;
        this.codes = codes;
        this.dataLoaderService = dataLoaderService;
        this.verificationService = verificationService;
        this.groupService = groupService;
        this.notificationService = notificationService;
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

    /** Gibt die aktive Einladung zurück oder erstellt eine neue (7 Tage gültig). */
    @Transactional(rollbackFor = Exception.class)
    public CreatedInvitation createInvitation(Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var user = dataLoaderService.getAuthenticatedUser();
        var group = dataLoaderService.loadGroupForUpdate(groupId);
        verificationService.verifyIsGroupOwner(user, group);
        var now = now();

        var open = invitationRepository.findFirstByGroupIdAndRevokedAtIsNull(group.getId());
        if (open.isPresent()) {
            var invitation = open.get();
            if (invitation.isActiveAt(now)) {
                try {
                    return new CreatedInvitation(toDto(invitation), false);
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
        invitationRepository.save(invitation);
        LOG.info("event=group_invitation_created invitationId={} groupId={} userId={} expiresAt={}",
                invitation.getId(), group.getId(), user.getId(), invitation.getExpiresAt());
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
     */
    @Transactional(readOnly = true, rollbackFor = Exception.class)
    public GroupInvitationPreviewDto preview(String normalizedCode, Long userId)
            throws UserNotFoundException, InvalidGroupInvitationException, GroupInvitationExpiredException {
        var user = dataLoaderService.loadUser(userId);
        var invitation = invitationRepository.findByCodeHash(codes.hash(normalizedCode))
                .orElseThrow(InvalidGroupInvitationException::new);
        if (!invitation.isActiveAt(now())) {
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
        return new GroupInvitationPreviewDto(group.getName(), group.getOwner().getName(), group.getCurrencyCode().name(),
                memberIds.size(), invitation.getExpiresAt().toInstant(ZoneOffset.UTC), memberIds.contains(user.getId()));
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
     *   <li>Mitglied aufnehmen, bestehende Notification {@code add-group-member} (nach Commit, nicht an den
     *       Beitretenden), Antwort wie ein Eintrag der Seitenleiste.</li>
     * </ol>
     * Jede Exception rollt die Transaktion vollständig zurück.
     */
    @Transactional(rollbackFor = Exception.class)
    public GroupSideNavDto join(String normalizedCode, Long userId) throws UserNotFoundException,
            InvalidGroupInvitationException, GroupInvitationExpiredException, MemberAlreadyExistsException {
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
        if (!invitation.isActiveAt(now())) {
            throw new GroupInvitationExpiredException();
        }
        var alreadyMember = group.getOwner().getId().equals(userId)
                || group.getMembers().stream().anyMatch(member -> member.getId().equals(userId));
        if (alreadyMember) {
            throw new MemberAlreadyExistsException("Member already exists");
        }

        var groupMembersDto = groupService.addMemberInternal(group, user);
        notificationService.sendGroupMemberAddedNotification(group.getId(), groupMembersDto);
        LOG.info("event=group_invitation_accepted invitationId={} groupId={} userId={}",
                invitation.getId(), group.getId(), userId);
        return new GroupSideNavDto(group);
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
                invitation.getCreatedAt().toInstant(ZoneOffset.UTC), invitation.getExpiresAt().toInstant(ZoneOffset.UTC));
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
