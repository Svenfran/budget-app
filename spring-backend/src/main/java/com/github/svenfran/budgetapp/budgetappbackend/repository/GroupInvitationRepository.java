package com.github.svenfran.budgetapp.budgetappbackend.repository;

import com.github.svenfran.budgetapp.budgetappbackend.constants.InvitationRevokeReason;
import com.github.svenfran.budgetapp.budgetappbackend.entity.GroupInvitation;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.CrudRepository;
import org.springframework.data.repository.query.Param;

import java.time.LocalDateTime;
import java.util.Optional;

/**
 * Gruppeneinladungen (DIV-125). Schreibzugriffe nur unter der Sperre der Gruppenzeile
 * ({@code DataLoaderService.loadGroupForUpdate}); die Einladungszeilen selbst werden nicht gesperrt.
 */
public interface GroupInvitationRepository extends CrudRepository<GroupInvitation, Long> {

    Optional<GroupInvitation> findByCodeHash(String codeHash);

    /**
     * Nur die Gruppen-ID zum Code, ohne die Einladung als Entity zu laden: Der Beitritt ermittelt damit die zu sperrende
     * Gruppe und lädt die Einladung erst nach der Sperre (sonst bliebe ein veralteter Zustand im Persistence Context).
     */
    @Query("select i.groupId from GroupInvitation i where i.codeHash = :codeHash")
    Optional<Long> findGroupIdByCodeHash(@Param("codeHash") String codeHash);

    /** Die nicht beendete Einladung der Gruppe (aktiv oder abgelaufen); höchstens eine (partieller Unique-Index). */
    Optional<GroupInvitation> findFirstByGroupIdAndRevokedAtIsNull(Long groupId);

    boolean existsByCodeHash(String codeHash);

    /**
     * Beendet die nicht beendete Einladung der Gruppe (Owner-Wechsel, E3). Bereits geladene Einladungs-Entities im
     * Persistence Context sind danach veraltet.
     */
    @Modifying(flushAutomatically = true)
    @Query("""
            update GroupInvitation i set i.revokedAt = :now, i.revokeReason = :reason
            where i.groupId = :groupId and i.revokedAt is null
            """)
    int revokeOpenByGroupId(@Param("groupId") Long groupId, @Param("now") LocalDateTime now,
                            @Param("reason") InvitationRevokeReason reason);

    /** Löscht alle Einladungen der Gruppe (Gruppen- und Kontolöschung). */
    @Modifying(flushAutomatically = true)
    @Query("delete from GroupInvitation i where i.groupId = :groupId")
    int deleteByGroupId(@Param("groupId") Long groupId);
}
