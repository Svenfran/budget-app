package com.github.svenfran.budgetapp.budgetappbackend.repository;

import com.github.svenfran.budgetapp.budgetappbackend.constants.SupportedCurrency;
import com.github.svenfran.budgetapp.budgetappbackend.entity.Group;
import com.github.svenfran.budgetapp.budgetappbackend.entity.User;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.CrudRepository;
import org.springframework.data.repository.query.Param;

import javax.persistence.LockModeType;
import java.util.Date;
import java.util.List;
import java.util.Optional;
import java.util.Set;


public interface GroupRepository extends CrudRepository<Group, Long> {

    List<Group> findGroupsByMembersInOrderById(Set<User> members);

    List<Group> findGroupsByOwnerOrderById(User owner);

    Optional<Group> findById(Long id);

    Group save(Group group);

    // Direktes UPDATE statt save(group): sperrt die Gruppenzeile sofort (nicht erst beim Flush) und serialisiert so
    // Anlagen und Umsortierungen der Einkaufslisten einer Gruppe
    @Modifying
    @Query("update Group g set g.lastUpdateShoppingList = :now where g.id = :groupId")
    void touchShoppingLists(@Param("groupId") Long groupId, @Param("now") Date now);

    // Erstes schreibendes Statement des Listen-Reorders: sperrt die Gruppenzeile wie touchShoppingLists
    @Modifying
    @Query("""
            update Group g set g.listOrderRevision = g.listOrderRevision + 1, g.lastUpdateShoppingList = :now
            where g.id = :groupId
            """)
    void lockForListReorder(@Param("groupId") Long groupId, @Param("now") Date now);

    /**
     * Lädt die Gruppe mit Zeilensperre (SELECT … FOR UPDATE, Muster SettlementRepository): Änderungen derselben Gruppe
     * über updateGroup laufen nacheinander, ein zweiter Währungswechsel liest die bereits geänderte Währung (DIV-77).
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select g from Group g where g.id = :id")
    Optional<Group> findByIdForUpdate(@Param("id") Long id);

    // Einziger Schreibweg der Gruppenwährung (currency_code ist updatable = false, DIV-77)
    @Modifying
    @Query("update Group g set g.currencyCode = :currencyCode where g.id = :groupId")
    void updateCurrencyCode(@Param("groupId") Long groupId, @Param("currencyCode") SupportedCurrency currencyCode);

    /** IDs der Gruppen, deren Owner der Nutzer ist – ohne Gruppen-Entities zu laden (Kontolöschung, DIV-125). */
    @Query("select g.id from Group g where g.owner.id = :userId")
    List<Long> findGroupIdsByOwnerId(@Param("userId") Long userId);

    /** IDs der Gruppen, in denen der Nutzer Mitglied ist – ohne Gruppen-Entities zu laden (Kontolöschung, DIV-125). */
    @Query("select g.id from Group g join g.members m where m.id = :userId")
    List<Long> findGroupIdsByMemberId(@Param("userId") Long userId);

    @Query("select g.listOrderRevision from Group g where g.id = :groupId")
    long findListOrderRevision(@Param("groupId") Long groupId);
}
