import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule } from '@angular/forms';
import { IonicModule } from '@ionic/angular';
import { TranslateModule } from '@ngx-translate/core';
import { GroupJoinCodeFieldComponent } from 'src/app/components/group-join-sheet/group-join-code-field.component';
import { GroupStartDateFieldComponent } from 'src/app/groupoverview/group-form-sheet/group-start-date-field/group-start-date-field.component';
import { OnboardingStartPageRoutingModule } from './onboarding-start-routing.module';
import { OnboardingStartPage } from './onboarding-start.page';

@NgModule({
  imports: [
    CommonModule,
    ReactiveFormsModule,
    IonicModule,
    TranslateModule,
    OnboardingStartPageRoutingModule,
    GroupJoinCodeFieldComponent,
    GroupStartDateFieldComponent,
  ],
  declarations: [OnboardingStartPage]
})
export class OnboardingStartPageModule {}
