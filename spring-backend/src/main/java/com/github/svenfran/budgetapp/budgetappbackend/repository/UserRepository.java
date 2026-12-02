package com.github.svenfran.budgetapp.budgetappbackend.repository;

import com.github.svenfran.budgetapp.budgetappbackend.entity.User;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.CrudRepository;
import org.springframework.data.repository.query.Param;

import javax.persistence.LockModeType;
import java.util.Optional;

public interface UserRepository extends CrudRepository<User, Long> {

    Optional<User> findById(Long id);

    Optional<User> findByEmail(String email);

    /**
     * Lädt den Nutzer mit Zeilensperre (SELECT … FOR UPDATE, DIV-65): serialisiert Login/Session-Erstellung mit
     * Passwort-/E-Mail-Änderung, Passwort-Reset und Konto-Löschung. Sperrreihenfolge: Nutzer vor Sessions.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select u from User u where u.id = :id")
    Optional<User> findByIdForUpdate(@Param("id") Long id);

    /** Wie {@link #findByIdForUpdate}, per bereits normalisierter E-Mail. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select u from User u where u.email = :email")
    Optional<User> findByEmailForUpdate(@Param("email") String email);

    /**
     * Sperrt die Nutzerzeile mit {@code FOR NO KEY UPDATE} (DIV-125), ohne die Entity zu laden; leer, wenn es den
     * Nutzer nicht gibt. Kollidiert mit {@link #findByIdForUpdate} ({@code FOR UPDATE}: Kontolöschung, Login,
     * Passwort-/E-Mail-Änderung) und mit sich selbst, lässt aber {@code FOR KEY SHARE} zu – die Sperre, die PostgreSQL
     * bei jeder Fremdschlüsselprüfung auf diesen Nutzer nimmt. So blockiert sie keine fremde Transaktion, die nur eine
     * Zeile mit FK auf den Nutzer schreibt (z. B. Settlement-Empfängerwechsel).
     */
    @Query(value = "select 1 from user_details where id = :id for no key update", nativeQuery = true)
    Optional<Integer> lockForNoKeyUpdate(@Param("id") Long id);

    /** Aktuelle E-Mail des Nutzers aus der Datenbank, ohne die Entity zu laden (DIV-125). */
    @Query("select u.email from User u where u.id = :id")
    Optional<String> findEmailById(@Param("id") Long id);

}
