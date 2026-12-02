package com.github.svenfran.budgetapp.budgetappbackend.controller;

import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.NotOwnerOfGroupException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.service.GroupInvitationService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/**
 * Gruppeneinladungen per Code (DIV-125). Die Admin-Endpunkte unter {@code /api/groups/{groupId}/invitation} stehen nur
 * dem Owner der Gruppe offen.
 */
@RestController
@RequestMapping("/api")
public class GroupInvitationController {

    private final GroupInvitationService groupInvitationService;

    public GroupInvitationController(GroupInvitationService groupInvitationService) {
        this.groupInvitationService = groupInvitationService;
    }

    /** 200 mit der aktiven Einladung, 204 ohne aktive Einladung. */
    @GetMapping("/groups/{groupId}/invitation")
    public ResponseEntity<GroupInvitationDto> getActiveInvitation(@PathVariable("groupId") Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        return groupInvitationService.getActiveInvitation(groupId)
                .map(ResponseEntity::ok)
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    /** 201 mit einer neuen Einladung, 200 mit der bereits aktiven (idempotent). */
    @PostMapping("/groups/{groupId}/invitation")
    public ResponseEntity<GroupInvitationDto> createInvitation(@PathVariable("groupId") Long groupId)
            throws UserNotFoundException, GroupNotFoundException, NotOwnerOfGroupException {
        var result = groupInvitationService.createInvitation(groupId);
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
