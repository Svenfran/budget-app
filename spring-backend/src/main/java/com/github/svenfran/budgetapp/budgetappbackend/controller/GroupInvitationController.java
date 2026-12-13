package com.github.svenfran.budgetapp.budgetappbackend.controller;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIpResolver;
import com.github.svenfran.budgetapp.budgetappbackend.dto.CreateGroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationAcceptDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationCodeDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationPreviewDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupSideNavDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.*;
import com.github.svenfran.budgetapp.budgetappbackend.service.GroupInvitationService;
import com.github.svenfran.budgetapp.budgetappbackend.service.GroupJoinService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import javax.servlet.http.HttpServletRequest;

/**
 * Gruppeneinladungen per Code (DIV-125). Die Admin-Endpunkte unter {@code /api/groups/{groupId}/invitation} stehen nur
 * dem Owner der Gruppe offen; Vorschau und Beitritt unter {@code /api/invitations/preview|accept} jedem angemeldeten
 * Nutzer.
 */
@RestController
@RequestMapping("/api")
public class GroupInvitationController {

    private final GroupInvitationService groupInvitationService;

    private final GroupJoinService groupJoinService;

    private final ClientIpResolver clientIpResolver;

    public GroupInvitationController(GroupInvitationService groupInvitationService, GroupJoinService groupJoinService,
                                     ClientIpResolver clientIpResolver) {
        this.groupInvitationService = groupInvitationService;
        this.groupJoinService = groupJoinService;
        this.clientIpResolver = clientIpResolver;
    }

    /**
     * Vorschau der Gruppe zu einem Code (jeder angemeldete Nutzer). Der Code steht im Body, nie in der URL. 404 bei
     * unbekanntem, ungültigem oder fehlendem Code, 410 bei abgelaufener/widerrufener Einladung, 429 bei zu vielen
     * Versuchen.
     */
    @PostMapping("/invitations/preview")
    public ResponseEntity<GroupInvitationPreviewDto> preview(@RequestBody(required = false) GroupInvitationCodeDto dto,
                                                             HttpServletRequest httpRequest)
            throws UserNotFoundException, TooManyGroupInvitationAttemptsException, InvalidGroupInvitationException,
            GroupInvitationExpiredException, InvitationStartInvalidException {
        return ResponseEntity.ok(groupJoinService.preview(dto, clientIpResolver.resolve(httpRequest)));
    }

    /**
     * Beitritt per Code (jeder angemeldete Nutzer): 200 mit der Gruppe wie in der Seitenleiste. Zusätzlich zu den
     * Fehlern der Vorschau 403 {@code MEMBER_ALREADY_EXISTS}, wenn der Nutzer schon Owner oder Mitglied ist, und
     * (DIV-134) 409 {@code INVITATION_START_CONFIRMATION_REQUIRED}, wenn bei festem Beteiligungsbeginn die Bestätigung
     * {@code confirmedCostShareStart} fehlt oder abweicht. Vorschau und Beitritt: 409 {@code INVITATION_START_INVALID},
     * wenn der Beginn nicht ermittelbar ist.
     */
    @PostMapping("/invitations/accept")
    public ResponseEntity<GroupSideNavDto> accept(@RequestBody(required = false) GroupInvitationAcceptDto dto,
                                                  HttpServletRequest httpRequest)
            throws UserNotFoundException, TooManyGroupInvitationAttemptsException, InvalidGroupInvitationException,
            GroupInvitationExpiredException, MemberAlreadyExistsException, InvitationStartInvalidException,
            InvitationStartConfirmationRequiredException {
        return ResponseEntity.ok(groupJoinService.join(dto, clientIpResolver.resolve(httpRequest)));
    }

    /** 200 mit der aktiven Einladung, 204 ohne aktive Einladung. */
    @GetMapping("/groups/{groupId}/invitation")
    public ResponseEntity<GroupInvitationDto> getActiveInvitation(@PathVariable("groupId") Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        return groupInvitationService.getActiveInvitation(groupId)
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    /**
     * 201 mit einer neuen Einladung, 200 mit der bereits aktiven (idempotent). Optionaler Body (DIV-134) mit dem
     * Beteiligungsbeginn; ohne Body unverändertes Verhalten. 400 {@code INVITATION_COST_SHARE_START_INVALID},
     * 409 {@code INVITATION_SETTINGS_CONFLICT}.
     */
    @PostMapping("/groups/{groupId}/invitation")
    public ResponseEntity<GroupInvitationDto> createInvitation(@PathVariable("groupId") Long groupId,
                                                               @RequestBody(required = false) CreateGroupInvitationDto body)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException,
            InvalidInvitationCostShareStartException, InvitationSettingsConflictException {
        var result = groupInvitationService.createInvitation(groupId, body);
        return new ResponseEntity<>(result.invitation(), result.created() ? HttpStatus.CREATED : HttpStatus.OK);
    }

    /** 204, auch wenn keine Einladung offen war. */
    @DeleteMapping("/groups/{groupId}/invitation")
    public ResponseEntity<Void> revokeInvitation(@PathVariable("groupId") Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        groupInvitationService.revokeInvitation(groupId);
        return ResponseEntity.noContent().build();
    }
}
