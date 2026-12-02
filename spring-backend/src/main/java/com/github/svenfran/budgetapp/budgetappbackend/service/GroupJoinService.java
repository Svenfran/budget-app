package com.github.svenfran.budgetapp.budgetappbackend.service;

import com.github.svenfran.budgetapp.budgetappbackend.config.ClientIp;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationCodeDto;
import com.github.svenfran.budgetapp.budgetappbackend.dto.GroupInvitationPreviewDto;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.GroupInvitationExpiredException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.InvalidGroupInvitationException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.TooManyGroupInvitationAttemptsException;
import com.github.svenfran.budgetapp.budgetappbackend.exceptions.UserNotFoundException;
import com.github.svenfran.budgetapp.budgetappbackend.helper.GroupInvitationCodes;
import org.springframework.stereotype.Service;

/**
 * Einstieg für Vorschau (und ab Phase 5 Beitritt) per Einladungscode (DIV-125). Bewusst <b>nicht</b> transaktional
 * (Muster {@link PasswordResetService}): Zuerst zählt {@link GroupInvitationRateLimiter} den Versuch in einer eigenen
 * Transaktion, die unabhängig vom Ergebnis committet; danach wird der Code normalisiert (formal ungültig → 404 ohne
 * Datenbankzugriff) und an die transaktionale Logik in {@link GroupInvitationService} übergeben – nur mit der User-ID,
 * nie mit einer Entity aus dieser Fassade.
 */
@Service
public class GroupJoinService {

    private final DataLoaderService dataLoaderService;
    private final GroupInvitationRateLimiter rateLimiter;
    private final GroupInvitationService groupInvitationService;

    public GroupJoinService(DataLoaderService dataLoaderService, GroupInvitationRateLimiter rateLimiter,
                            GroupInvitationService groupInvitationService) {
        this.dataLoaderService = dataLoaderService;
        this.rateLimiter = rateLimiter;
        this.groupInvitationService = groupInvitationService;
    }

    /** Vorschau der Gruppe zum Code; zählt für das Rate-Limit, auch wenn der Code ungültig ist. */
    public GroupInvitationPreviewDto preview(GroupInvitationCodeDto dto, ClientIp client)
            throws UserNotFoundException, TooManyGroupInvitationAttemptsException, InvalidGroupInvitationException,
            GroupInvitationExpiredException {
        var userId = dataLoaderService.getAuthenticatedUser().getId();
        rateLimiter.acquire(userId, client);
        return groupInvitationService.preview(normalize(dto), userId);
    }

    private static String normalize(GroupInvitationCodeDto dto) throws InvalidGroupInvitationException {
        return GroupInvitationCodes.normalize(dto == null ? null : dto.getCode())
                .orElseThrow(InvalidGroupInvitationException::new);
    }
}
