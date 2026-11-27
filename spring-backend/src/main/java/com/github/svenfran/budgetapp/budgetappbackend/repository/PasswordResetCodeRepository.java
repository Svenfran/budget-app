package com.github.svenfran.budgetapp.budgetappbackend.repository;

import com.github.svenfran.budgetapp.budgetappbackend.entity.PasswordResetCode;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.CrudRepository;
import org.springframework.data.repository.query.Param;

import java.time.LocalDateTime;
import java.util.Optional;

/**
 * Reset-Codes (DIV-121). Lesen und Schreiben der Zeile eines Nutzers nur unter dessen Nutzersperre
 * ({@code UserRepository.findByEmailForUpdate}/{@code findByIdForUpdate}); die Zeile selbst wird daher nicht gesperrt.
 */
public interface PasswordResetCodeRepository extends CrudRepository<PasswordResetCode, Long> {

    Optional<PasswordResetCode> findByUserId(Long userId);

    /**
     * Verwirft den Code des Nutzers (Kontolöschung, E-Mail-Änderung). Bereits geladene Code-Entities im Persistence
     * Context sind danach veraltet.
     */
    @Modifying(flushAutomatically = true)
    @Query("delete from PasswordResetCode c where c.userId = :userId")
    int deleteByUserId(@Param("userId") Long userId);

    /** Löscht Codes, die vor {@code threshold} abgelaufen sind (verwendete Codes laufen ebenfalls ab). */
    @Modifying(flushAutomatically = true)
    @Query("delete from PasswordResetCode c where c.expiresAt < :threshold")
    int deleteExpiredBefore(@Param("threshold") LocalDateTime threshold);
}
